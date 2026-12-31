import assert from 'node:assert/strict';
import test from 'node:test';
import type { Grievance, OutboxMessage } from '../../../Other_Files/shared/types.ts';

test('SQLite fanout follows the committed retry deadline and retries only the failed provider', async t => {
  t.mock.property(process, 'env', {
    NODE_ENV: 'test', NYAYAFLOW_PERSISTENCE: 'sqlite', NYAYAFLOW_SQLITE_PATH: ':memory:',
    NYAYAFLOW_ENABLE_TEST_FANOUT: 'true', TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'offline',
    TWILIO_WHATSAPP_FROM: '+12025550100', TWILIO_WHATSAPP_TO: '+12025550101',
  });
  const requests: string[] = [];
  const hook = 'https://hooks.example.com/alert';
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(new URL(url).hostname);
    return Response.json({}, { status: url === hook && requests.length <= 2 ? 503 : 202 });
  });
  const { persistence } = await import('./persistence.ts');
  t.after(() => persistence.close());
  const { NyayaFlowStore } = await import('./store.ts');
  const { outboxJob } = await import('../controlPlane/outboxDelivery.ts');
  t.mock.method(NyayaFlowStore.prototype, 'seedFromDisk', () => {});
  const store = new NyayaFlowStore();
  Object.assign(store.webhookBridge, { enabled: true, target_url: hook });
  const g = { id: 'GRV-TEST', case_version: 1, citizen_session_id: 'web', original_text: 'Repair road' } as Grievance;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const message = await persistence.runInTransactionAsync(() => {
    persistence.persistGrievance(g);
    return store.dispatchOutbox({ grievanceId: g.id, grievance: g, channel: 'WORKFLOW_ALERT',
      idempotencyKey: 'repair', recipient: 'Desk', payload: { event: 'REPAIR', summary: 'Repair road' } });
  });
  const pump = () => persistence.processJobsOnce({ outbox_fanout: outboxJob(store) });
  const read = () => persistence.fetchRecordById<OutboxMessage>(message.message_id);
  assert.equal(await pump(), 1);
  const due = (await read())!.auto_delivery!.next_attempt_at;
  assert.equal(Date.parse(due) - Date.now(), 2000);
  t.mock.timers.tick(1999);
  assert.equal(await pump(), 0);
  t.mock.timers.tick(1);
  assert.equal(await pump(), 1);
  assert.equal((await read())?.delivery_status, 'ACCEPTED');
  assert.equal(persistence.getSyncStatus().pending_jobs, 0);
  assert.deepEqual(requests.sort(), ['api.twilio.com', 'hooks.example.com', 'hooks.example.com']);
});
