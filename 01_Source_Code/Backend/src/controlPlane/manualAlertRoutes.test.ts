import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import https from 'node:https';
import test from 'node:test';
import express from 'express';
import type { Grievance } from '../../../Other_Files/shared/types.ts';

test('officer alerts require fresh review and record both operator receipts without editing the ticket', async t => {
  const env = {
    NODE_ENV: 'test', NYAYAFLOW_PERSISTENCE: 'memory', NYAYAFLOW_AUTH_REQUIRED: 'true',
    NYAYAFLOW_ENABLE_TEST_FANOUT: 'true', PUBLIC_APP_URL: 'https://portal.example.com',
    TELEGRAM_BOT_TOKEN: 'offline-telegram', TELEGRAM_CHAT_ID: '-1001234567',
    RESEND_API_KEY: 'offline-resend', NYAYAFLOW_ADMIN_EMAIL: 'desk@example.com',
    NOTIFY_EMAIL_FROM: 'alerts@example.com', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1',
  };
  t.mock.property(process, 'env', env);
  const ticket: Grievance = {
    id: 'GRV-2026-1234', trace_id: 'TRC-alert', case_version: 2, citizen_session_id: 'TG-123456789',
    citizen_name_masked: 'C***', citizen_contact_masked: '***', language: 'en',
    original_text: 'Road repair', normalized_english_query: 'Road repair', ai_summary: 'Road repair',
    category_id: 'C001', category_name: 'Roads', subcategory_name: 'Pothole',
    department_id: 'D001', department_name: 'Roads', taluka: 'Nanded', locality: 'Market', landmark: null,
    sensitive: false, identity_hiding: false, ai_auto_closed: false, urgency: 'Medium', sentiment: 'Neutral',
    resolution_actor: null, resolution_notes: null, copilot_draft: null, incident_id: null,
    submitted_at: '2026-01-01T00:00:00Z', due_at: '2026-01-03T00:00:00Z', spans: [],
    status: 'IN_PROGRESS', policy_decision: 'ALLOW', policy_rule_id: 'TEST', priority_band: 'P3',
    confidence: 1, priority_score: 30, priority_breakdown: {
      severity_score: 10, urgency_score: 10, population_score: 10, total_score: 30, band: 'P3',
      distinct_citizens: 1, hazard_cues: [], floor_applied: false, reasons: [],
    },
  };

  const loopback = globalThis.fetch;
  const trail = `${env.PUBLIC_APP_URL}/traces/${ticket.trace_id}`;
  const trace = { trace_id: ticket.trace_id, privacy_mode: 'PII_REDACTED_COARSE_GEO_ONLY',
    decision_evidence_record: { grievance_id: ticket.id } };
  const reads = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === `${env.PUBLIC_APP_URL}/api/v1/traces/${ticket.trace_id}`) return Response.json(trace);
    assert.equal(url, trail);
    return new Response('<div id="root"></div>', { headers: { 'content-type': 'text/html' } });
  });
  const targets: unknown[] = [];
  const posts = t.mock.method(https, 'request', (opts: https.RequestOptions, callback: (res: EventEmitter) => void) => {
    const telegram = opts.hostname === 'api.telegram.org';
    return Object.assign(new EventEmitter(), {
      write(body: string) {
        const message = JSON.parse(body);
        targets.push([opts.hostname, telegram ? message.chat_id : message.to]);
        assert.ok(message.text.includes(ticket.id) && message.text.includes(trail));
      },
      end() {
        const response = Object.assign(new EventEmitter(), { statusCode: 200 });
        callback(response);
        response.emit('data', Buffer.from(telegram ? '{"ok":true}' : '{"id":"test-email"}'));
        response.emit('end');
      },
    });
  });

  const { globalStore: store } = await import('../db/store.ts');
  const { createApiRouter } = await import('../routes.ts');
  const { signLocalJwt } = await import('../security/auth.ts');
  const token = signLocalJwt({
    user_id: 'OFF-1', role: 'OFFICER', taluka_id: ticket.taluka, auth_provider: 'local',
    full_name: 'Test Officer', email: 'officer@example.invalid', created_at: new Date().toISOString(),
  });
  const server = express().use(express.json()).use('/api/v1', createApiRouter()).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}/api/v1/officer/notifications`;
  async function request(expected: number, body?: object) {
    const res = await loopback(`${base}/${body ? 'manual-alert' : 'status'}`, {
      method: body ? 'POST' : 'GET', redirect: 'error', body: JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
    const text = await res.text();
    assert.equal(res.status, expected, text.slice(0, 180));
    if (res.ok) return JSON.parse(text);
  }

  const alert = { channels: ['telegram', 'email'], telegram_audience: 'operator', message: 'Inspect the repair.' };
  const reviewed = { ...alert, grievance_id: ticket.id, case_version: ticket.case_version };
  store.upsertGrievance(ticket);
  const status = await request(200);
  assert.equal(status.persistence.mode, 'memory');
  assert.equal(status.notifications.manual_alerts_enabled, true);
  await request(403, alert);
  await request(409, { ...alert, grievance_id: ticket.id });
  await request(409, { ...reviewed, case_version: ticket.case_version - 1 });
  store.autonomyMode = 'READ_ONLY';
  assert.equal((await request(200)).notifications.manual_alerts_enabled, false);
  await request(403, reviewed);
  store.autonomyMode = 'GUARDED';
  for (const restriction of [{ sensitive: true }, { identity_hiding: true }, { taluka: 'Biloli' }]) {
    store.upsertGrievance({ ...ticket, ...restriction });
    await request(403, reviewed);
  }
  assert.equal(reads.mock.callCount(), 0);

  // Another officer updates the case while the public trail is being checked.
  store.upsertGrievance(ticket);
  const version = ticket.case_version + 1;
  reads.mock.mockImplementationOnce(async () => {
    store.upsertGrievance({ ...ticket, case_version: version });
    return Response.json(trace);
  });
  await request(409, reviewed);
  assert.equal(posts.mock.callCount(), 0);
  assert.equal(store.outbox.length, 0);

  const result = await request(200, { ...reviewed, case_version: version });
  assert.equal(result.public_trail_url, trail);
  assert.deepEqual(targets, [['api.telegram.org', env.TELEGRAM_CHAT_ID], ['api.resend.com', [env.NYAYAFLOW_ADMIN_EMAIL]]]);
  assert.equal(store.grievances.get(ticket.id)?.case_version, version);
  assert.equal(store.outbox.length, 1);
  const [entry] = store.outbox;
  assert.equal(entry.grievance_id, ticket.id);
  assert.equal(entry.message_id, result.outbox_message_id);
  assert.equal(entry.delivery_status, 'ACCEPTED');
  assert.deepEqual(entry.channel_receipts, result.receipts);
  assert.deepEqual(entry.channel_receipts?.map(r => [r.channel, r.ok]), [['telegram', true], ['email', true]]);
});
