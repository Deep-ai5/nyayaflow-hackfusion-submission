import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { DenseVectorManager } from '../agents/denseVectorIndex.ts';
import { executeOfficerApproval, runGrievancePipeline } from '../agents/pipeline.ts';
import { NyayaFlowPersistence, persistence } from '../db/persistence.ts';
import { NyayaFlowStore } from '../db/store.ts';
import { orderKey } from './cases.ts';
import { updateIncident } from './incidents.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), '.rollback-'));
  const sqlitePath = join(dir, 'cases.sqlite');
  const db = new NyayaFlowPersistence({ forceMode: 'sqlite', sqlitePath });
  const sql = new DatabaseSync(sqlitePath);
  t.after(() => {
    sql.close();
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  assert.equal(db.mode, 'sqlite');

  // The workflow imports a singleton. Route its calls to this test's real SQLite instance.
  for (const method of [
    'runInTransactionAsync',
    'runInTransaction',
    'afterCommit',
    'expectVersion',
    'expectInsert',
    'persistGrievance',
    'persistIncident',
    'persistApproval',
    'persistAlert',
    'persistEvidencePhoto',
    'persistAuditLog',
    'persistOutboxMessage',
  ] as const) {
    t.mock.method(persistence, method, db[method].bind(db));
  }

  // Missing credentials exercise the local manual-review path and disable trace exports.
  for (const key of ['GEMINI_API_KEY', 'LANGFUSE_PUBLIC_KEY', 'LANGSMITH_API_KEY']) {
    const value = process.env[key];
    delete process.env[key];
    if (value !== undefined) {
      t.after(() => {
        process.env[key] = value;
      });
    }
  }
  const store = new NyayaFlowStore();
  store.denseVectors = new DenseVectorManager(async () => []);
  const submit = (session: string) =>
    runGrievancePipeline(store, {
      citizen_session_id: session,
      submission_key: `submission-${session}`,
      original_text: 'Potholes on Market Road',
      normalized_english_query: 'Potholes on Market Road',
      category_id: 'C001',
      language: 'en',
      taluka: 'Nanded',
      locality: 'Market Road',
      urgency: 'Medium',
      sentiment: 'Neutral',
      confidence: 0.95,
    });

  const rows = sql.prepare('SELECT * FROM nyayaflow_records ORDER BY record_id');
  const published = () => ({
    grievances: store.grievances,
    categories: store.grievancesByCategory,
    traces: store.grievanceByTraceId,
    vectors: store.grievanceVectors,
    submissions: store.submissionIds,
    incidents: store.incidents,
    approvals: store.approvals,
    alerts: store.alerts,
    evidence: store.evidencePhotos,
    audit: store.auditLogs,
    auditByGrievance: store.auditLogsByGrievance,
    auditByTrace: store.auditLogsByTraceId,
    outbox: store.outbox,
    keys: store.outboxKeys,
    byKey: store.outboxByKey,
    byGrievance: store.outboxByGrievance,
    grievancesVersion: store.grievancesVersion,
    logsVersion: store.logsVersion,
    mutationsVersion: store.mutationsVersion,
  });

  async function expectRollback(on: 'evidence_photo' | 'approval' | 'audit_log', write: () => Promise<unknown>) {
    const before = structuredClone(published());
    const saved = rows.all();
    assert.ok(saved.length > 0);
    // Abort the last statement, after earlier writes have reached SQLite.
    const operation = on === 'approval' ? 'UPDATE' : 'INSERT';
    // For a two-member review, let the first member's audit insert succeed too.
    const lastMember = on === 'audit_log'
      ? `AND (SELECT COUNT(*) FROM nyayaflow_records WHERE record_type = 'audit_log') = ${before.audit.length + 2}`
      : '';
    sql.exec(`CREATE TRIGGER fail_write AFTER ${operation} ON nyayaflow_records
      WHEN NEW.record_type = '${on}' ${lastMember}
      BEGIN SELECT RAISE(ABORT, 'forced rollback'); END`);
    await assert.rejects(write, /forced rollback/);
    sql.exec('DROP TRIGGER fail_write');
    assert.deepEqual(rows.all(), saved);
    assert.deepEqual(published(), before);
  }
  return { db, store, submit, expectRollback };
}

test('a stale incident or case edit cannot overwrite the committed membership or publish changes', async (t) => {
  const { db, store, submit } = fixture(t);
  const first = await submit('first');
  const second = await submit('second');
  const incident = structuredClone(store.incidents.get(second.incident_id!)!);
  const third = await submit('third');
  assert.equal(third.incident_id, incident.incident_id);
  let published = false;
  await assert.rejects(db.runInTransactionAsync(() => {
    db.persistIncident(incident);
    db.afterCommit(() => { published = true; });
  }), /Concurrent case update/);
  await assert.rejects(db.runInTransactionAsync(() => {
    db.expectVersion(first);
    db.persistGrievance(first);
    db.afterCommit(() => { published = true; });
  }), /Concurrent case update/);
  assert.equal(published, false);
  const state = await db.loadAll();
  assert.equal(state.incidents[0].members.length, 3);
  assert.equal(state.grievances.find(g => g.id === first.id)?.incident_id, incident.incident_id);
});

for (const existing of [false, true]) {
  const change = existing ? 'incident membership' : 'a new incident link and replacement approval';
  test(`failed photo intake rolls back ${change}`, async (t) => {
    const { db, store, submit, expectRollback } = fixture(t);
    const anchor = await submit('first');
    const originalApproval = anchor.workflow?.approvalId;
    assert.ok(originalApproval);
    const priorId = existing ? (await submit('second')).incident_id : null;
    if (existing) assert.ok(priorId);
    const withPhoto = async () => {
      const report = await submit('with-photo');
      assert.ok(report.incident_id);
      if (existing) assert.equal(report.incident_id, priorId);
      store.saveEvidencePhoto({
        grievance_id: report.id,
        uploaded_at: report.submitted_at,
        mime: 'image/png',
        size_bytes: 3,
        clean_base64: 'YWJj',
        sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      });
      return report;
    };

    await expectRollback('evidence_photo', () => db.runInTransactionAsync(withPhoto));
    const retry = await db.runInTransactionAsync(withPhoto);
    assert.ok(retry.incident_id);
    const linked = store.grievances.get(anchor.id);
    assert.equal(linked?.incident_id, retry.incident_id);
    assert.equal(store.approvals.get(originalApproval)?.status, 'EXPIRED');
    assert.ok(linked?.workflow?.approvalId);
    assert.equal(store.approvals.get(linked.workflow.approvalId)?.status, 'PENDING');
    assert.equal(store.incidents.get(retry.incident_id)?.members.length, existing ? 3 : 2);
    assert.equal(store.submissionIds.get('submission-with-photo'), retry.id);
    assert.ok(store.evidencePhotos.has(retry.id));
    const saved = await db.loadAll();
    assert.equal(saved.evidencePhotos.length, 1);
    for (const g of saved.grievances) {
      assert.equal(g.priority_breakdown.distinct_citizens, existing ? 3 : 2);
      assert.equal(g.priority_score, retry.priority_score);
    }
  });
}

test('failed approval leaves the request pending and publishes no audit or outbox entries', async (t) => {
  const { db, store, submit, expectRollback } = fixture(t);
  const report = await submit('first');
  const approvalId = report.workflow?.approvalId;
  assert.ok(approvalId);
  assert.equal(store.approvals.get(approvalId)?.status, 'PENDING');
  const approve = () => {
    const result = executeOfficerApproval({
      store,
      approvalId,
      approverId: 'officer',
      approverRole: 'SUPERVISOR',
    });
    assert.equal(result.ok, true, result.reason);
  };

  await expectRollback('approval', () => db.runInTransactionAsync(approve));
  await db.runInTransactionAsync(approve);
  assert.equal(store.approvals.get(approvalId)?.status, 'CONSUMED');
  assert.equal(store.grievances.get(report.id)?.case_version, report.case_version + 1);
  assert.equal(store.outboxByKey.get(orderKey(report))?.grievance_id, report.id);
  assert.equal(store.outboxByGrievance.get(report.id)?.length, 1);
  assert.equal(store.auditLogs.filter((log) => log.operation === 'approve_action').length, 1);
  const saved = await db.loadAll();
  assert.equal(saved.outbox.length, 1);
  assert.equal(saved.auditLogs.filter((log) => log.operation === 'approve_action').length, 1);
});

for (const action of ['confirm', 'unlink'] as const) {
  test(`failed officer incident ${action} rolls back both members and retries exactly once`, async (t) => {
    const { db, store, submit, expectRollback } = fixture(t);
    const first = await submit('first');
    const second = await submit('second');
    const id = second.incident_id!;
    const proposal = store.incidents.get(id)!;
    assert.equal(proposal.status, 'AI_PROPOSED');
    const confirming = action === 'confirm';
    if (!confirming) await updateIncident(store, proposal, 'confirm', 'officer');
    const original = store.incidents.get(id)!;
    assert.equal(original.status, confirming ? 'AI_PROPOSED' : 'CONFIRMED');
    const members = [first, second].map(g => store.grievances.get(g.id)!);
    const approvalCount = store.approvals.size;
    for (const g of members) {
      assert.equal(store.approvals.get(g.workflow!.approvalId!)?.status, 'PENDING');
    }

    // Exercise the workflow's own transaction, without an outer transaction masking a partial commit.
    const review = () => updateIncident(store, original, action, 'officer', confirming ? undefined : second.id);
    await expectRollback('audit_log', review);
    const retry = await review();
    assert.ok(retry);
    const incident = store.incidents.get(id)!;
    assert.equal(incident.case_version, original.case_version! + 1);
    assert.equal(incident.status, confirming ? 'CONFIRMED' : 'REJECTED');
    assert.equal(incident.distinct_citizen_count, confirming ? 2 : 1);
    assert.deepEqual(incident.members.map(m => [m.grievance_id, m.link_state]), confirming
      ? [[first.id, 'CONFIRMED'], [second.id, 'CONFIRMED']]
      : [[first.id, 'REJECTED']]);

    const operation = confirming ? 'confirm_incident' : 'unlink_incident_member';
    const event = confirming ? 'INCIDENT_LINK_CONFIRMED' : 'INCIDENT_LINK_REMOVED';
    assert.equal(store.approvals.size, approvalCount + 2);
    for (const prior of members) {
      const g = store.grievances.get(prior.id)!;
      assert.equal(g.incident_id, confirming ? id : null);
      assert.equal(g.case_version, prior.case_version + 1);
      assert.equal(store.grievanceByTraceId.get(g.trace_id), g);
      assert.deepEqual(store.getGrievancesByCategory(g.category_id).filter(item => item.id === g.id), [g]);
      assert.equal(store.submissionIds.get(g.submission_key!), g.id);
      assert.equal(store.approvals.get(prior.workflow!.approvalId!)?.status, 'EXPIRED');
      const approval = store.approvals.get(g.workflow!.approvalId!)!;
      assert.equal(approval.status, 'PENDING');
      assert.equal(approval.case_version, g.case_version);
      assert.equal(approval.grievance_id, g.id);

      const logs = store.auditLogs.filter(l => l.grievance_id === g.id && l.operation === operation);
      assert.equal(logs.length, 1);
      assert.deepEqual(store.getAuditLogsForGrievance(g.id).filter(l => l.operation === operation), logs);
      assert.deepEqual(store.getAuditLogsForTrace(g.trace_id).filter(l => l.operation === operation), logs);
      assert.equal(g.workflow!.events.length, prior.workflow!.events.length + 1);
      assert.equal(g.workflow!.events.at(-1)?.reason, logs[0].reasoning_summary);
      const key: string = `${id}-v${incident.case_version}-${action}-${g.id}`;
      const notice = store.outboxByKey.get(key)!;
      assert.ok(store.outboxKeys.has(key));
      assert.equal(notice.payload.event, event);
      assert.equal(notice.payload.incident_id, id);
      assert.deepEqual(store.outbox.filter(m => m.grievance_id === g.id && m.payload.event === event), [notice]);
      assert.deepEqual(store.outboxByGrievance.get(g.id)?.filter(m => m.payload.event === event), [notice]);
    }

    const saved = await db.loadAll();
    // SQLite stores JSON (omitting undefined fields) and may return rows in any order.
    function checkRows<T>(persisted: T[], published: Iterable<T>) {
      const expected: T[] = JSON.parse(JSON.stringify([...published]));
      assert.equal(persisted.length, expected.length);
      assert.deepEqual(new Set(persisted), new Set(expected));
    }
    checkRows(saved.incidents, store.incidents.values());
    checkRows(saved.grievances, store.grievances.values());
    checkRows(saved.approvals, store.approvals.values());
    checkRows(saved.alerts, store.alerts.values());
    checkRows(saved.auditLogs, store.auditLogs);
    checkRows(saved.outbox, store.outbox);
  });
}
