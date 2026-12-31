import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { computeDepartmentBottlenecksAndHotspots } from '../agents/incidentAndSla.ts';
import { verifyAndConsumeApproval } from '../controlPlane/approvalGate.ts';
import { needsApproval, orderKey, tick } from '../workflow/cases.ts';
import { filenames, snapshot } from '../workflow/policy.ts';
import { caseView } from '../workflow/privacy.ts';
import { parseCaseHistoryCsv } from './csvParser.ts';
import { seedGrievancesFromDataset } from './datasetSeeder.ts';
import { NyayaFlowPersistence, persistence } from './persistence.ts';
import { NyayaFlowStore } from './store.ts';

const now = '2026-12-01T10:00:00.000Z';

test('history keeps short resolution times and excludes missing, invalid or nonpositive durations', () => {
  const dates = ['2026-12-01T10:30:00Z', '', 'invalid', now, '2026-12-01T09:00:00Z'];
  const csv = ['submission_date,resolution_date', ...dates.map(end => `${now},${end}`)].join('\n');
  assert.deepEqual(parseCaseHistoryCsv(csv).map(row => row.resolution_hours), [0.5, null, null, null, null]);
});

// Exercise the real transaction, including the workflow helpers' singleton writes.
function fixture(t: TestContext, sqlitePath = ':memory:') {
  const db = new NyayaFlowPersistence({ forceMode: 'sqlite', sqlitePath });
  t.after(() => db.close());
  assert.equal(db.mode, 'sqlite');
  for (const method of [
    'getStatus', 'loadAll', 'runInTransactionAsync', 'afterCommit', 'expectInsert', 'expectVersion',
    'persistGrievance', 'persistApproval', 'persistAlert', 'persistAuditLog', 'persistOutboxMessage',
  ] as const) {
    t.mock.method(persistence, method, db[method].bind(db));
  }
  const store = new NyayaFlowStore();
  t.mock.method(store, 'getEffectiveNowIso', () => now);
  return { db, store };
}

test('the 800 CSV cases retain their dates, outcomes and privacy, with usable V1 approvals', async (t) => {
  const { db, store } = fixture(t);
  const source = structuredClone(store.caseHistory);
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const embedding = t.mock.method(store.denseVectors, 'embedKeyedTexts', () => assert.fail('Unexpected embedding'));
  const before = store.getBottlenecksAndHotspots();
  await db.runInTransactionAsync(async () => {
    const result = await seedGrievancesFromDataset(store);
    assert.deepEqual(result, {
      seeded_count: 800,
      open_count: 304,
      resolved_count: 496,
      review_count: 66,
      sensitive_count: 127,
      alerts_created: 304,
    });
    assert.equal(store.grievances.size, 0);
    assert.equal(store.alerts.size, 0);
    assert.equal(store.approvals.size, 0);
    assert.equal(store.auditLogs.length, 0);
    assert.equal(store.mutationsVersion, 0);
  });

  assert.equal(db.getMetricsStats().sqlite_transactions, 1);
  assert.equal(network.mock.callCount(), 0);
  assert.equal(embedding.mock.callCount(), 0);
  assert.deepEqual(store.caseHistory, source);
  assert.equal(store.grievances.size, 800);
  assert.equal(store.grievanceVectors.size, 800);
  assert.equal(store.grievanceByTraceId.size, 800);
  assert.equal(store.approvals.size, 66);
  assert.equal(store.alerts.size, 304);
  assert.equal(store.auditLogs.length, 1);
  assert.equal(store.outbox.length, 0);
  assert.equal(store.incidents.size, 0);

  for (const row of source) {
    const g = store.grievances.get(row.grievance_id)!;
    assert.ok(g?.workflow, row.grievance_id);
    assert.equal(store.grievanceByTraceId.get(g.trace_id), g);
    assert.ok(store.getGrievancesByCategory(row.category_id).includes(g));
    assert.equal(g.department_id, row.department_id);
    assert.equal(g.original_text, row.complaint_text);
    assert.equal(g.submitted_at, `${row.submission_date}T00:00:00.000Z`);
    assert.equal(Date.parse(g.due_at) - Date.parse(g.submitted_at), row.sla_days * 86_400_000);
    assert.equal(g.workflow.deadline, g.due_at);
    assert.equal(g.workflow.version, 1);
    assert.equal(g.workflow.events[0].at, g.submitted_at);
    assert.equal(g.priority_score, g.priority_breakdown.total_score);
    assert.equal(g.priority_band, g.priority_breakdown.band);
    assert.equal(g.sensitive, row.sensitive);
    assert.equal(g.identity_hiding, row.identity_hiding);
    assert.equal(g.ai_auto_closed, row.ai_auto_closed);
    assert.equal(g.resolution_notes, row.resolution_text || null);
    assert.equal(g.resolution_actor, row.resolution_actor === 'NOT_RESOLVED' ? null : row.resolution_actor);
    assert.deepEqual(g.spans, []);
    assert.deepEqual(g.expected_pipeline, []);
    assert.equal(g.incident_id, null);
    assert.equal(g.copilot_draft, null);

    const protectedRow = row.sensitive || row.identity_hiding;
    if (protectedRow) {
      const view = caseView(g);
      assert.equal(view.citizen_session_id, 'Withheld');
      assert.equal(view.locality, 'Withheld');
      assert.equal(view.resolution_notes, null);
      assert.ok(!JSON.stringify(view).includes(row.complaint_text));
      assert.equal(g.ai_auto_closed, false);
    }
    if (row.status === 'Resolved' || row.status === 'Closed') {
      assert.equal(g.status, 'RESOLVED');
      assert.equal(g.workflow.repairedAt, `${row.resolution_date}T00:00:00.000Z`);
      assert.equal(g.workflow.events.at(-1)?.reason, row.status);
      assert.equal(g.workflow.approvalId, undefined);
      continue;
    }

    assert.equal(g.workflow.repairedAt, undefined);
    assert.equal(needsApproval(g), protectedRow);
    if (!protectedRow) {
      assert.equal(g.status, row.status === 'Submitted' ? 'SUBMITTED' : 'IN_PROGRESS');
      assert.equal(g.workflow.approvalId, undefined);
      continue;
    }
    assert.equal(g.status, 'PENDING_HUMAN_REVIEW');
    assert.ok(g.workflow.review);
    assert.ok(g.workflow.events.at(-1)?.reason.includes(row.status));
    const approval = store.approvals.get(g.workflow.approvalId!)!;
    assert.equal(approval.grievance_id, g.id);
    assert.equal(approval.created_at, now);
    assert.equal(approval.expires_at, '2026-12-03T10:00:00.000Z');
    assert.ok(!JSON.stringify(approval.action_payload).includes(row.complaint_text));
    assert.ok(verifyAndConsumeApproval({
      approval, currentCaseVersion: g.case_version, currentPolicyVersion: 1, nowIso: now,
    }).ok);
  }

  const { hotspots, bottlenecks } = store.getBottlenecksAndHotspots();
  assert.equal(hotspots.reduce((sum, h) => sum + h.active_cases, 0), 304);
  assert.equal(hotspots.reduce((sum, h) => sum + h.historical_cases, 0), 496);
  assert.equal(bottlenecks.reduce((sum, b) => sum + b.active_open_cases, 0), 304);
  assert.equal(bottlenecks.reduce((sum, b) => sum + b.historical_cases, 0), 496);
  for (const b of bottlenecks) {
    assert.equal(b.p75_hours, before.bottlenecks.find(x => x.department_id === b.department_id)!.p75_hours);
  }
});

test('read-only and REST-only stores stay empty; ASK_ALWAYS requires all 304 open assignments to be reviewed', async (t) => {
  const { store, db } = fixture(t);
  store.autonomyMode = 'READ_ONLY';
  assert.equal((await seedGrievancesFromDataset(store)).seeded_count, 0);
  store.autonomyMode = 'ASK_ALWAYS';
  const shared = t.mock.getter(persistence, 'isSharedDbEnabled', () => true);
  const pool = t.mock.getter(persistence, 'postgresPoolEnabled', () => false);
  assert.equal((await seedGrievancesFromDataset(store)).seeded_count, 0);
  assert.equal(db.getMetricsStats().sqlite_writes, 0);
  shared.mock.restore();
  pool.mock.restore();

  assert.equal((await seedGrievancesFromDataset(store)).review_count, 304);
  assert.equal(store.approvals.size, 304);
  assert.equal(store.outbox.length, 0);
});

test('a late SQLite failure rolls back every row and index; retry, restart and the next sweep work', async (t) => {
  const dir = mkdtempSync(join(process.cwd(), '.dataset-seed-'));
  const sqlitePath = join(dir, 'demo.sqlite');
  const { db, store } = fixture(t, sqlitePath);
  try {
    const sql = new DatabaseSync(sqlitePath);
    try {
      sql.exec(`CREATE TRIGGER abort_seed AFTER INSERT ON nyayaflow_records
        WHEN NEW.record_type = 'audit_log' BEGIN SELECT RAISE(ABORT, 'forced rollback'); END`);
      await assert.rejects(seedGrievancesFromDataset(store), /forced rollback/);
      assert.deepEqual(sql.prepare('SELECT record_id FROM nyayaflow_records').all(), []);
      sql.exec('DROP TRIGGER abort_seed');
    } finally {
      sql.close();
    }
    assert.equal(store.mutationsVersion, 0);
    assert.equal(store.grievances.size, 0);
    assert.equal(store.grievancesByCategory.size, 0);
    assert.equal(store.grievanceByTraceId.size, 0);
    assert.equal(store.grievanceVectors.size, 0);
    assert.equal(store.approvals.size, 0);
    assert.equal(store.alerts.size, 0);
    assert.equal(store.auditLogs.length, 0);

    const attempts = await Promise.all([seedGrievancesFromDataset(store), seedGrievancesFromDataset(store)]);
    assert.deepEqual(attempts.map(r => r.seeded_count), [800, 0]);
    assert.equal((await seedGrievancesFromDataset(new NyayaFlowStore())).seeded_count, 0);
    db.close();
    t.mock.restoreAll();
    const { db: reopened, store: restored } = fixture(t, sqlitePath);
    try {
      assert.equal(await restored.hydrateFromPersistence(), 800);
      assert.deepEqual(restored.grievances, store.grievances);
      assert.deepEqual(restored.approvals, store.approvals);
      assert.deepEqual(restored.alerts, store.alerts);
      assert.equal(restored.auditLogs.length, 1);
      assert.equal(restored.outbox.length, 0);
      assert.equal((await seedGrievancesFromDataset(restored)).seeded_count, 0);
      assert.equal(reopened.getMetricsStats().sqlite_writes, 0);

      const original = restored.grievances.get('GRV-00003')!;
      const oldId = original.workflow!.approvalId!;
      await reopened.runInTransactionAsync(() => tick(restored, now));
      const updated = restored.grievances.get(original.id)!;
      assert.equal(updated.workflow!.level, 'Human intervention');
      assert.equal(updated.due_at, original.due_at);
      assert.equal(restored.approvals.get(oldId)?.status, 'EXPIRED');
      assert.equal(restored.approvals.get(updated.workflow!.approvalId!)?.case_version, updated.case_version);
      assert.ok(!restored.outboxByKey.has(orderKey(updated)));
    } finally {
      reopened.close();
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('invalid demo rows fail before publishing and changed policy versions skip the entire seed', async (t) => {
  const { db, store } = fixture(t);
  const last = store.caseHistory.at(-1)!;
  for (const patch of [
    { grievance_id: store.caseHistory[0].grievance_id }, { status: 'Unknown' },
    { submission_date: '2025-02-30' }, { data_origin: 'OTHER' },
  ]) {
    store.caseHistory[store.caseHistory.length - 1] = { ...last, ...patch };
    await assert.rejects(seedGrievancesFromDataset(store), /dataset|demo/i);
  }
  store.caseHistory[store.caseHistory.length - 1] = last;
  store.categories.get('C001')!.policy_version = 2;
  assert.equal((await seedGrievancesFromDataset(store)).seeded_count, 0);
  store.categories.get('C001')!.policy_version = 1;
  store.installSnapshot(snapshot(2, Object.fromEntries(
    filenames.map(name => [name, readFileSync(`Database/fixtures/policy/V2/${name}`, 'utf8')]),
  )));
  assert.equal((await seedGrievancesFromDataset(store)).seeded_count, 0);
  assert.equal(store.grievances.size, 0);
  assert.equal(db.getMetricsStats().sqlite_writes, 0);
});

test('a reopened ticket takes precedence over its CSV assignment while the original duration remains', async (t) => {
  const { store } = fixture(t);
  await seedGrievancesFromDataset(store);
  const [unmatched, previous] = store.caseHistory;
  const moved = {
    ...store.grievances.get(previous.grievance_id)!,
    status: 'REOPENED_DISPUTE' as const,
    department_id: 'D001',
    taluka: 'Nanded',
  };
  const { bottlenecks, hotspots } = computeDepartmentBottlenecksAndHotspots({
    history: [unmatched, previous],
    grievances: [moved, moved],
    categories: store.getCategoriesList(), departments: [...store.departments.values()],
  });
  const original = bottlenecks.find(b => b.department_id === previous.department_id)!;
  assert.equal(original.historical_cases, 0);
  assert.equal(original.p75_hours, previous.resolution_hours);
  assert.equal(bottlenecks.find(b => b.department_id === 'D001')!.active_open_cases, 1);
  assert.deepEqual(hotspots.map(h => [h.taluka, h.active_cases, h.historical_cases, h.top_category]), [
    ['Nanded', 1, 0, moved.category_name], ['Bhokar', 0, 1, unmatched.category],
  ]);
});
