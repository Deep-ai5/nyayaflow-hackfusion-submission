import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import express from 'express';
import { DEFAULT_DECIDER_THRESHOLDS } from '../agents/deciderClient.ts';
import { runGrievancePipeline } from '../agents/pipeline.ts';
import { globalStore as store } from '../db/store.ts';
import { createApiRouter } from '../routes.ts';
import { signLocalJwt } from '../security/auth.ts';
import { orderKey } from './cases.ts';
import { filenames } from './policy.ts';

test('Officer changes are versioned, replace an eligible order once and preserve manual routing through policy updates', async (t) => {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}/api/v1`;
  const token = (role: 'ADMIN' | 'CITIZEN') => signLocalJwt({
    user_id: role, role, full_name: 'Demo', email: `${role}@example.invalid`,
    auth_provider: 'local', taluka_id: null, created_at: new Date().toISOString(),
  });
  const admin = token('ADMIN'), citizen = token('CITIZEN');
  async function write(path: string, body: unknown, code = 200, bearer = admin, method = 'POST') {
    const r = await fetch(`${base}/${path}`, {
      method, headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    assert.equal(r.status, code, `${path}: ${text.slice(0, 180)}`);
    return r.ok ? JSON.parse(text) : undefined;
  }
  const ticket = await runGrievancePipeline(store, {
    citizen_session_id: 'CITIZEN', language: 'en', category_id: 'C001',
    original_text: 'Potholes on Market Road in Nanded.', normalized_english_query: 'Potholes along Market Road',
    taluka: 'Nanded', locality: 'Market Road', landmark: 'Clock tower',
    urgency: 'Medium', sentiment: 'Neutral', confidence: 0.96,
    decider_override: {
      status: 'OK', model: 'local-test', latency_ms: 0, rule_fired: null, reason: 'Local test',
      is_danger: false, is_protected: false, escalate_to_human: false,
      probabilities: { danger: 0.01, protected: 0.01, category_fits: 0.99 },
      confidences: { danger: 0.99, protected: 0.99, category_fits: 0.99 },
      thresholds: DEFAULT_DECIDER_THRESHOLDS, redacted_input_preview: '',
    },
  });
  const path = `grievances/${ticket.id}`;
  const read = () => store.grievances.get(ticket.id)!;
  const orders = () => store.outbox.filter((m) => m.idempotency_key.startsWith(`${ticket.id}-WORK-ORDER`));
  assert.equal(orders().length, 1);
  assert.equal(ticket.department_id, 'D001');
  const assign = { version: ticket.case_version, department_id: 'D002' };
  await write(`officer/${path}/assign`, assign, 403, citizen);
  await write(`${path}/assign`, { department_id: 'D002' }, 409);
  await write(`${path}/assign`, { ...assign, department_id: 'invalid' }, 422);
  const moved = await write(`officer/${path}/assign`, assign);
  assert.equal(moved.workflow.assignment, 2);
  assert.equal(moved.workflow.manualDepartment, 'D002');
  assert.equal(moved.status, 'WORK_ORDER_DISPATCHED');
  assert.equal(store.outboxByKey.get(orderKey(moved))?.channel, 'WORK_ORDER');
  assert.equal(store.outboxByKey.get(orderKey(moved))?.recipient, store.departments.get('D002')!.department_name);
  assert.equal(orders().length, 2);
  await write(`${path}/assign`, assign, 409, admin, 'PATCH');
  await write(`${path}/status`, { version: assign.version, status: 'IN_PROGRESS' }, 409, admin, 'PATCH');
  await write(`${path}/assign`, { ...assign, version: moved.case_version });
  assert.equal(read().case_version, moved.case_version);
  assert.equal(store.getAuditLogsForGrievance(ticket.id).filter((e) => e.operation === 'officer_reassign_department').length, 1);

  for (const version of [2, 3]) {
    const files = Object.fromEntries(filenames.map((f) => [f, readFileSync(`Database/fixtures/policy/V${version}/${f}`, 'utf8')]));
    const { digest } = await write('admin/policy/preview', { version, files });
    await write('admin/policy/activate', { version, files, digest });
    assert.equal(read().department_id, 'D002');
    assert.equal(read().submitted_at, ticket.submitted_at);
    assert.equal(read().workflow!.assignment, 2);
    assert.equal(orders().length, 2);
  }
  assert.deepEqual(read().workflow!.missing, ['access_blocked']);
  const oldId = read().workflow!.approvalId!;
  const pending = await write(`${path}/assign`, { version: read().case_version, department_id: 'D003' }, 200, admin, 'PATCH');
  assert.equal(store.approvals.get(oldId)?.status, 'EXPIRED');
  assert.equal(pending.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(orders().length, 2);
  await write(`approvals/${pending.workflow.approvalId}/approve`, {}, 409);
  const answered = await write(`${path}/workflow/answers`, { version: pending.case_version, answers: { access_blocked: false } }, 200, citizen);
  assert.equal(answered.department_id, 'D003');
  assert.equal(answered.workflow.manualDepartment, 'D003');
  assert.equal(answered.workflow.assignment, 3);
  assert.equal(store.approvals.get(pending.workflow.approvalId)?.status, 'EXPIRED');
  assert.equal(store.approvals.get(answered.workflow.approvalId)?.action_payload.department_id, 'D003');
  await write(`approvals/${answered.workflow.approvalId}/approve`, {});
  await write(`approvals/${answered.workflow.approvalId}/approve`, {}, 403);
  assert.equal(orders().length, 3);
  assert.equal(store.outboxByKey.get(orderKey(read()))?.channel, 'WORK_ORDER');
  assert.equal(store.outboxByKey.get(orderKey(read()))?.recipient, store.departments.get('D003')!.department_name);
  await write(`officer/${path}/status`, { version: read().case_version, status: 'IN_PROGRESS' });
  assert.equal(read().status, 'IN_PROGRESS');
});
