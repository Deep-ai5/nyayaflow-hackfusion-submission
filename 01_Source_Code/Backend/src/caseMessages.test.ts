import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { createApiRouter } from './routes.ts';
import { globalStore } from './db/store.ts';
import { signLocalJwt } from './security/auth.ts';
import { runGrievancePipeline } from './agents/pipeline.ts';

test('Ticket follow-up, escalation nudge, officer reply, photo proof, and protected redaction', async (t) => {
  const prevAuth = process.env.NYAYAFLOW_AUTH_REQUIRED;
  const prevSecret = process.env.NYAYAFLOW_AUTH_SECRET;
  process.env.NYAYAFLOW_AUTH_REQUIRED = 'true';
  process.env.NYAYAFLOW_AUTH_SECRET = 'case-messages-test-secret-key-32-chars-minimum';

  const nowIso = new Date().toISOString();
  const citizenToken = signLocalJwt({
    user_id: 'CIT-MSG-1',
    role: 'CITIZEN',
    email: 'citizen1@example.invalid',
    full_name: 'Citizen One',
    auth_provider: 'local',
    created_at: nowIso,
  });
  const otherCitizenToken = signLocalJwt({
    user_id: 'CIT-MSG-2',
    role: 'CITIZEN',
    email: 'citizen2@example.invalid',
    full_name: 'Citizen Two',
    auth_provider: 'local',
    created_at: nowIso,
  });
  const officerToken = signLocalJwt({
    user_id: 'OFF-MSG-1',
    role: 'ADMIN',
    email: 'admin@example.invalid',
    full_name: 'District Admin',
    auth_provider: 'local',
    created_at: nowIso,
  });

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  t.after(() => {
    server.close();
    if (prevAuth === undefined) delete process.env.NYAYAFLOW_AUTH_REQUIRED;
    else process.env.NYAYAFLOW_AUTH_REQUIRED = prevAuth;
    if (prevSecret === undefined) delete process.env.NYAYAFLOW_AUTH_SECRET;
    else process.env.NYAYAFLOW_AUTH_SECRET = prevSecret;
  });

  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  async function call(path: string, method: 'GET' | 'POST', bearer: string, body?: unknown, expected = 200) {
    const res = await fetch(`${baseUrl}/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    assert.equal(res.status, expected, text.slice(0, 240));
    return text.startsWith('{') ? JSON.parse(text) : text;
  }

  const g = await runGrievancePipeline(globalStore, {
    citizen_session_id: 'CIT-MSG-1',
    original_text: 'Broken water valve near Station Road Nanded',
    normalized_english_query: 'Broken water valve near Station Road Nanded',
    ai_summary: 'Water valve leak at Station Road',
    language: 'en',
    category_id: 'C003',
    taluka: 'Nanded',
    locality: 'Station Road',
    urgency: 'High',
    sentiment: 'Urgent',
    confidence: 0.92,
  });

  const pixels = Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, i) => (i * 5) % 251));
  const pngBase64 = (
    await sharp(pixels, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer()
  ).toString('base64');

  // 1. Citizen posts follow-up with photo evidence
  const follow = await call(
    `grievances/${g.id}/messages`,
    'POST',
    citizenToken,
    {
      body: 'Leak has increased since morning, sharing fresh photo. Contact 9822011223.',
      kind: 'FOLLOWUP',
      version: g.case_version,
      proof_base64: pngBase64,
      proof_mime: 'image/png',
    },
    201
  );
  assert.equal(follow.ok, true);
  assert.equal(follow.message.sender_role, 'CITIZEN');
  assert.equal(follow.message.kind, 'FOLLOWUP');
  assert.equal(follow.message.rule_id, 'RULE_CITIZEN_FOLLOWUP_LOGGED');
  assert.ok(follow.message.attachment_preview.startsWith('data:image/jpeg;base64,'));
  assert.doesNotMatch(follow.message.body, /9822011223/);
  assert.equal(follow.grievance.followup_count, 1);

  // 2. Stale version returns 409
  await call(
    `grievances/${g.id}/messages`,
    'POST',
    citizenToken,
    { body: 'Stale resend', kind: 'FOLLOWUP', version: g.case_version },
    409
  );

  // 3. Another citizen cannot read or post on this ticket
  await call(`grievances/${g.id}/messages`, 'GET', otherCitizenToken, undefined, 403);
  await call(
    `grievances/${g.id}/messages`,
    'POST',
    otherCitizenToken,
    { body: 'Snooping', kind: 'FOLLOWUP' },
    403
  );

  // 4. Citizen sends escalation nudge
  const nudge = await call(
    `grievances/${g.id}/messages`,
    'POST',
    citizenToken,
    { body: 'Requesting urgent supervisor review due to water waste.', kind: 'ESCALATION_NUDGE' },
    201
  );
  assert.equal(nudge.message.rule_id, 'RULE_CITIZEN_ESCALATION_NUDGE');

  // 5. Officer replies on the same thread
  const reply = await call(
    `grievances/${g.id}/messages`,
    'POST',
    officerToken,
    { body: 'Water crew dispatched to Station Road; valve replacement scheduled.', kind: 'OFFICER_REPLY' },
    201
  );
  assert.equal(reply.message.sender_role, 'ADMIN');
  assert.equal(reply.message.rule_id, 'RULE_OFFICER_REPLY_LOGGED');

  // 6. GET messages returns all 3 messages + linked audit logs
  const thread = await call(`grievances/${g.id}/messages`, 'GET', citizenToken, undefined, 200);
  assert.equal(thread.messages.length, 3);
  assert.ok(thread.audit_logs.some((l: { rule_id: string }) => l.rule_id === 'RULE_CITIZEN_FOLLOWUP_LOGGED'));
  assert.ok(thread.audit_logs.some((l: { rule_id: string }) => l.rule_id === 'RULE_CITIZEN_ESCALATION_NUDGE'));
  assert.ok(thread.audit_logs.some((l: { rule_id: string }) => l.rule_id === 'RULE_OFFICER_REPLY_LOGGED'));

  // 7. Protected case redacts message body and omits attachment previews in view
  const prot = await runGrievancePipeline(globalStore, {
    citizen_session_id: 'CIT-MSG-1',
    original_text: 'Sensitive whistleblower complaint regarding harassment',
    normalized_english_query: 'Sensitive whistleblower complaint',
    ai_summary: 'Protected safety complaint',
    language: 'en',
    category_id: 'C017',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'High',
    sentiment: 'Distressed',
    confidence: 0.9,
  });
  await call(
    `grievances/${prot.id}/messages`,
    'POST',
    officerToken,
    { body: 'Confidential officer follow-up note', kind: 'OFFICER_REPLY' },
    201
  );
  const protThread = await call(`grievances/${prot.id}/messages`, 'GET', officerToken, undefined, 200);
  assert.equal(protThread.messages[0].body, 'Protected message');
});
