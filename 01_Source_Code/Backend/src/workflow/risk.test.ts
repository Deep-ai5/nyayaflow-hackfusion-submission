import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Grievance } from '../../../Other_Files/shared/types.ts';
import { NyayaFlowPersistence, persistence } from '../db/persistence.ts';
import { NyayaFlowStore } from '../db/store.ts';
import { refreshRisk, tick, workflow } from './cases.ts';

const atHour = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour)).toISOString();

function fixture(t: TestContext) {
  const db = new NyayaFlowPersistence({ forceMode: 'sqlite', sqlitePath: ':memory:' });
  t.after(() => db.close());
  assert.equal(db.mode, 'sqlite');
  for (const method of ['afterCommit', 'expectVersion', 'persistOutboxMessage', 'persistGrievance'] as const) {
    t.mock.method(persistence, method, db[method].bind(db));
  }
  const writes = t.mock.method(persistence, 'persistAlert', db.persistAlert.bind(db));

  t.mock.method(NyayaFlowStore.prototype, 'seedFromDisk', () => {});
  const store = new NyayaFlowStore();
  const g = {
    id: 'GRV-RISK',
    trace_id: 'TRACE-RISK',
    category_id: 'TEST',
    department_id: 'D001',
    status: 'IN_PROGRESS',
    case_version: 1,
    submitted_at: atHour(0),
    due_at: atHour(48),
    sensitive: false,
    identity_hiding: false,
  } as Grievance;
  workflow(g);
  // At intake P75 is 20h. After 12h, the surviving cases take 16, 20 and 60h in total.
  store.historyDurationsByCategory.set('TEST', [8, 12, 16, 20, 60]);
  store.upsertGrievance(g);
  db.persistGrievance(g);
  const sweep = (hour: number) => db.runInTransactionAsync(() => refreshRisk(store, atHour(hour)));
  return { db, store, g, sweep, writes };
}

test('refreshRisk warns before the deadline, replaces the warning at breach and clears resolved cases', async (t) => {
  const { store, g, sweep, writes } = fixture(t);
  await sweep(0);
  assert.equal(store.alerts.size, 0);
  assert.equal(store.outbox.length, 0);

  await sweep(12);
  const [warning] = store.alerts.values();
  assert.equal(warning.alert_type, 'PROACTIVE_SLA_RISK');
  assert.equal(warning.grievance_id, g.id);
  assert.equal(warning.created_at, atHour(12));
  assert.equal(warning.sla_hours, 48);
  assert.equal(warning.predicted_hours, 60);
  assert.equal(store.outbox.length, 1);
  assert.equal(store.outbox[0].grievance_id, g.id);
  assert.equal(store.outbox[0].recipient, workflow(g).owner);
  assert.equal(store.outbox[0].channel, 'WORKFLOW_ALERT');

  await sweep(13);
  assert.deepEqual([...store.alerts.values()], [warning]);
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(store.outbox.length, 1);

  await sweep(48);
  const [breach] = store.alerts.values();
  assert.equal(breach.alert_type, 'SLA_BREACHED');
  assert.equal(breach.created_at, g.due_at);
  await sweep(49);
  assert.deepEqual([...store.alerts.values()], [breach]);
  assert.equal(writes.mock.callCount(), 2);
  assert.equal(store.outbox.length, 1);

  store.upsertGrievance({ ...g, status: 'RESOLVED', case_version: 2 });
  await sweep(50);
  assert.equal(store.alerts.size, 0);
  assert.equal(store.outbox.length, 1);
});

test('refreshRisk retires the prediction when no historical duration exceeds the case age', async (t) => {
  const { store, sweep, writes } = fixture(t);
  store.historyDurationsByCategory.set('TEST', [12, 36, 40]);
  await sweep(36);
  const [warning] = store.alerts.values();
  assert.equal(warning.predicted_hours, 40);
  assert.match(warning.evidence_summary, /75%/);
  assert.doesNotMatch(warning.evidence_summary, /exceeds/);
  assert.match(String(store.outbox[0].payload.event), /75%/);

  await sweep(40);
  await sweep(41);
  const [elapsedOnly] = store.alerts.values();
  assert.equal(elapsedOnly.alert_type, 'PROACTIVE_SLA_RISK');
  assert.equal(elapsedOnly.predicted_hours, 0);
  assert.match(elapsedOnly.evidence_summary, /P75 unavailable/);
  assert.equal(writes.mock.callCount(), 2);
  assert.equal(store.outbox.length, 1);
});

test('a delayed sweep accounts for every missed window once without closing the case', async (t) => {
  const { db, store, g } = fixture(t);
  g.policy_decision = 'ALLOW';
  const catchUp = () => db.runInTransactionAsync(() => tick(store, atHour(100)));
  assert.equal(await catchUp(), 3);
  assert.equal(await catchUp(), 0);
  const current = (await db.loadAll()).grievances[0];
  assert.equal(current.status, 'IN_PROGRESS');
  assert.equal(current.workflow?.level, 'Human intervention');
  assert.deepEqual(current.workflow?.events.filter(e => e.reason.startsWith('Missed')).map(e => e.reason.split(' ')[1]), [48,72,84].map(atHour));
  assert.equal(store.outbox.length, 3);
});

test('refreshRisk rolls back warnings, notifications and stale alert removal on a version conflict', async (t) => {
  const { db, store, g, sweep } = fixture(t);
  const newer = { ...g, case_version: 2 };
  db.persistGrievance(newer);
  const before = store.mutationsVersion;
  await assert.rejects(sweep(12), /Concurrent case update/);
  assert.equal(store.mutationsVersion, before);
  assert.equal(store.alerts.size, 0);
  assert.equal(store.outbox.length, 0);
  assert.equal(store.outboxByKey.size, 0);
  const saved = await db.loadAll();
  assert.deepEqual(saved.alerts, []);
  assert.deepEqual(saved.outbox, []);

  store.upsertGrievance(newer);
  await sweep(12);
  const [warning] = store.alerts.values();
  assert.equal(warning.alert_type, 'PROACTIVE_SLA_RISK');
  assert.equal(store.outbox.length, 1);

  db.persistGrievance({ ...newer, case_version: 3 });
  await assert.rejects(sweep(48), /Concurrent case update/);
  assert.deepEqual([...store.alerts.values()], [warning]);
  assert.deepEqual((await db.loadAll()).alerts, [warning]);
});
