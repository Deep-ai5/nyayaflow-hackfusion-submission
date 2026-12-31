import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Grievance, OutboxMessage } from '../../../Other_Files/shared/types.ts';

const webhook = 'https://hooks.example.com/workflow';
const operator = '-1001234567';
const citizen = '123456789';
const whatsapp = {
  TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'offline-test',
  TWILIO_WHATSAPP_FROM: '+12025550101', TWILIO_WHATSAPP_TO: '+12025550102',
};

async function fixture(t: TestContext) {
  // Install an isolated environment before the persistence singleton is constructed.
  t.mock.property(process, 'env', {
    NODE_ENV: 'test', NYAYAFLOW_PERSISTENCE: 'memory', NYAYAFLOW_ENABLE_TEST_FANOUT: 'true',
    TELEGRAM_BOT_TOKEN: 'offline-test', TELEGRAM_CHAT_ID: operator,
  });
  const status = { telegram: 200, webhook: 202, whatsapp: 201 };
  const telegram: { chat_id: string; text: string }[] = [];
  const post = t.mock.method(https, 'request', (opts: https.RequestOptions, callback: (res: EventEmitter) => void) => {
    return Object.assign(new EventEmitter(), {
      write: (body: string) => telegram.push(JSON.parse(body)),
      end() {
        const response = Object.assign(new EventEmitter(), { statusCode: status.telegram });
        callback(response);
        response.emit('data', Buffer.from(JSON.stringify({ ok: status.telegram === 200 })));
        response.emit('end');
      },
    });
  });
  t.after(() => {
    for (const call of post.mock.calls) assert.equal((call.arguments[0] as https.RequestOptions).hostname, 'api.telegram.org');
  });
  const requests: { url: string; body: string }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, body: String(init.body) });
    return Response.json({}, { status: url === webhook ? status.webhook : status.whatsapp });
  });

  const { persistence } = await import('../db/persistence.ts');
  const { NyayaFlowStore } = await import('../db/store.ts');
  const { planDelivery, deliverOutboxMessage } = await import('./outboxDelivery.ts');
  assert.equal(persistence.mode, 'memory');
  t.mock.method(NyayaFlowStore.prototype, 'seedFromDisk', () => {});
  const store = new NyayaFlowStore();
  const g: Grievance = {
    id: 'GRV-2026-9876', trace_id: 'TRC-test', case_version: 1, citizen_session_id: `TG-${citizen}`,
    citizen_name_masked: 'C***', citizen_contact_masked: '***', language: 'en',
    original_text: 'Road repair', normalized_english_query: 'Road repair', ai_summary: 'Road repair',
    category_id: 'C001', category_name: 'Roads', subcategory_name: 'Pothole',
    department_id: 'TEST', department_name: 'Roads', taluka: 'Nanded', locality: 'Market', landmark: null,
    sensitive: false, identity_hiding: false, ai_auto_closed: false, urgency: 'Medium', sentiment: 'Neutral',
    resolution_actor: null, resolution_notes: null, copilot_draft: null, incident_id: null,
    submitted_at: '2026-01-01T00:00:00Z', due_at: '2026-01-03T00:00:00Z', spans: [],
    status: 'IN_PROGRESS', policy_decision: 'ALLOW', policy_rule_id: 'TEST', priority_band: 'P3',
    confidence: 1, priority_score: 30, priority_breakdown: {
      severity_score: 10, urgency_score: 10, population_score: 10, total_score: 30, band: 'P3',
      distinct_citizens: 1, hazard_cues: [], floor_applied: false, reasons: [],
    },
  };
  store.grievances.set(g.id, g);
  const event = {
    grievanceId: g.id, idempotencyKey: 'repair', channel: 'WORKFLOW_ALERT' as const,
    recipient: 'directory@example.invalid',
    payload: { event: 'REPAIR_STARTED', message: 'Road repair 9876543210', note: 'private note', chat_id: '99999' },
  };

  // Exercise single attempts explicitly without starting a competing background delivery.
  function pending(channel: OutboxMessage['channel'] = event.channel) {
    const message = store.dispatchOutbox({ ...event, channel, idempotencyKey: `${channel}:${store.outbox.length}`,
      skipAutoLiveFanout: true });
    message.auto_delivery = planDelivery(store, message, g);
    assert.ok(message.auto_delivery);
    message.delivery_status = 'PENDING';
    return message;
  }
  const deliver = (message: OutboxMessage) => deliverOutboxMessage(store, message);
  return { store, persistence, g, event, pending, deliver, status, telegram, requests };
}

test('rollback discards the alert; commit publishes and sends once to the configured operator', async t => {
  const { store, persistence, event, telegram } = await fixture(t);
  const stage = async () => {
    const message = store.dispatchOutbox(event);
    assert.equal(message.delivery_status, 'PENDING');
    await setImmediate();
    assert.equal(store.outbox.length, 0);
    assert.equal(telegram.length, 0);
    return message;
  };
  await assert.rejects(persistence.runInTransactionAsync(async () => {
    await stage();
    throw new Error('case rolled back');
  }), /case rolled back/);
  await setImmediate();
  assert.equal(store.outboxByKey.has(event.idempotencyKey), false);
  assert.equal(telegram.length, 0);

  const message = await persistence.runInTransactionAsync(stage);
  await setImmediate();
  assert.equal(message.delivery_status, 'ACCEPTED');
  assert.equal(message.channel_receipts?.[0].audience, 'operator');
  assert.equal(store.dispatchOutbox(event).message_id, message.message_id);
  await setImmediate();
  assert.deepEqual(telegram.map(m => m.chat_id), [operator]);
  assert.match(telegram[0].text, /Road repair/);
  assert.doesNotMatch(telegram[0].text, /9876543210|private note|directory@/);
});

test('protected and example cases, simulated deliveries and a read-only desk stay internal', async t => {
  const { store, persistence, g, event, telegram, requests } = await fixture(t);
  Object.assign(store.webhookBridge, { enabled: true, target_url: webhook });
  const record = (grievance: Grievance) => store.dispatchOutbox({
    ...event, grievance, idempotencyKey: `case:${store.outbox.length}`,
  });
  for (const restriction of [
    { sensitive: true }, { identity_hiding: true }, { is_danger_case: true }, { injection_blocked: true },
    { internal_example: true }, { citizen_session_id: 'dataset:1' }, { citizen_session_id: 'CIT-EX-1' },
  ]) {
    const message = record({ ...g, ...restriction });
    assert.equal(message.delivery_status, 'RECORDED');
    assert.equal(message.auto_delivery, undefined);
  }
  assert.equal(persistence.withoutLiveDelivery(() => record(g)).delivery_status, 'DELIVERED_TO_MOCK_OUTBOX');
  assert.equal(store.dispatchOutbox({ ...event, channel: 'MOCK_WEBHOOK' }).delivery_status, 'DELIVERED_TO_MOCK_OUTBOX');
  store.autonomyMode = 'READ_ONLY';
  assert.equal(record(g).delivery_status, 'RECORDED');
  await setImmediate();
  assert.deepEqual([telegram.length, requests.length], [0, 0]);
});

test('delivery rechecks the committed case, read-only mode and shutdown after planning', async t => {
  const { store, g, pending, deliver, telegram, requests } = await fixture(t);
  Object.assign(store.webhookBridge, { enabled: true, target_url: webhook });
  const [protectedCase, readOnly, paused] = [pending(), pending(), pending()];
  store.grievances.set(g.id, { ...g, identity_hiding: true });
  await deliver(protectedCase);
  store.grievances.set(g.id, g);
  store.autonomyMode = 'READ_ONLY';
  await deliver(readOnly);
  store.autonomyMode = 'GUARDED';
  process.env.NYAYAFLOW_ENABLE_LIVE_ALERTS = 'false';
  await deliver(paused);
  assert.deepEqual([telegram.length, requests.length], [0, 0]);
});

test('citizen notices go only to the private ticket chat; web reporters have no operator fallback', async t => {
  const { store, g, event, pending, deliver, telegram, requests } = await fixture(t);
  Object.assign(store.webhookBridge, { enabled: true, target_url: webhook });
  const notice = pending('CITIZEN_NOTICE');
  await deliver(notice);
  assert.equal(notice.delivery_status, 'ACCEPTED');
  assert.deepEqual(notice.channel_receipts?.map(r => r.audience), ['citizen']);
  g.citizen_session_id = 'web-reporter';
  assert.equal(store.dispatchOutbox({ ...event, channel: 'CITIZEN_NOTICE' }).delivery_status, 'RECORDED');
  await setImmediate();
  assert.deepEqual(telegram.map(m => m.chat_id), [citizen]);
  assert.doesNotMatch(telegram[0].text, /9876543210/);
  assert.equal(requests.length, 0);
});

test('changed operator, webhook and ticket holder destinations are withheld without redirect or retry', async t => {
  const { store, g, pending, deliver, telegram, requests } = await fixture(t);
  Object.assign(store.webhookBridge, { enabled: true, target_url: webhook });
  Object.assign(process.env, whatsapp, { RESEND_API_KEY: 'offline-test', NOTIFY_EMAIL_TO: 'desk@example.com' });
  const alert = pending();
  const notice = pending('CITIZEN_NOTICE');
  assert.doesNotMatch(JSON.stringify([alert.auto_delivery, notice.auto_delivery]),
    /offline-test|desk@example|hooks\.example|12025550102|1001234567|123456789/);
  process.env.TELEGRAM_CHAT_ID = '-234567';
  process.env.NOTIFY_EMAIL_TO = 'other@example.com';
  process.env.TWILIO_WHATSAPP_TO = '+12025550103';
  store.webhookBridge.target_url = 'https://hooks.example.com/other';
  g.citizen_session_id = 'TG-55555';
  for (const message of [alert, notice]) {
    assert.equal(await deliver(message), false);
    assert.equal(message.delivery_status, 'FAILED');
    assert.equal(message.auto_delivery, undefined);
    for (const receipt of message.channel_receipts!) {
      assert.equal(receipt.http_status, 403);
      assert.equal(receipt.target_masked, 'withheld');
    }
  }
  assert.deepEqual(alert.channel_receipts?.map(r => r.channel).sort(), ['email', 'telegram', 'whatsapp']);
  assert.equal(alert.external_webhook_receipt?.http_status, 403);
  assert.deepEqual(notice.channel_receipts?.map(r => r.audience), ['citizen']);
  assert.deepEqual([telegram.length, requests.length], [0, 0]);
});

test('deliverOutboxMessage retries only the throttled channel and keeps accepted Telegram and webhook receipts', async t => {
  const { store, pending, deliver, status, telegram, requests } = await fixture(t);
  Object.assign(process.env, whatsapp);
  Object.assign(store.webhookBridge, { enabled: true, target_url: webhook });
  const message = pending();
  status.whatsapp = 429;
  assert.equal(await deliver(message), true);
  assert.equal(message.delivery_status, 'PARTIAL');
  const accepted = structuredClone(message.channel_receipts?.find(r => r.channel === 'telegram'));
  const webhookReceipt = structuredClone(message.external_webhook_receipt);
  assert.equal(accepted?.ok, true);
  assert.equal(webhookReceipt?.ok, true);
  assert.equal(message.channel_receipts?.find(r => r.channel === 'whatsapp')?.http_status, 429);
  const hook = requests.filter(r => r.url === webhook);
  assert.equal(hook.length, 1);
  assert.match(hook[0].body, /Road repair/);
  assert.doesNotMatch(hook[0].body, /9876543210|private note|chat_id|directory@/);

  status.whatsapp = 201;
  assert.equal(await deliver(message), false);
  assert.equal(message.delivery_status, 'ACCEPTED');
  assert.equal(message.auto_delivery, undefined);
  assert.equal(message.channel_receipts?.length, 2);
  assert.deepEqual(message.channel_receipts?.find(r => r.channel === 'telegram'), accepted);
  assert.deepEqual(message.external_webhook_receipt, webhookReceipt);
  assert.equal(message.channel_receipts?.find(r => r.channel === 'whatsapp')?.ok, true);
  assert.deepEqual(telegram.map(m => m.chat_id), [operator]);
  assert.deepEqual(requests.map(r => new URL(r.url).hostname).sort(), ['api.twilio.com', 'api.twilio.com', 'hooks.example.com']);
});

test('a retryable webhook failure does not repeat a permanent channel rejection', async t => {
  const { store, pending, deliver, status, telegram, requests } = await fixture(t);
  Object.assign(store.webhookBridge, { enabled: true, target_url: webhook });
  status.telegram = 400;
  status.webhook = 503;
  const message = pending();
  assert.equal(await deliver(message), true);
  assert.equal(message.delivery_status, 'FAILED');
  status.webhook = 202;
  assert.equal(await deliver(message), false);
  assert.equal(message.delivery_status, 'PARTIAL');
  assert.equal(message.channel_receipts?.[0].http_status, 400);
  assert.equal(message.external_webhook_receipt?.ok, true);
  assert.equal(telegram.length, 1);
  assert.deepEqual(requests.map(r => r.url), [webhook, webhook]);
});
