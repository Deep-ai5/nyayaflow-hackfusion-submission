import assert from 'node:assert/strict';
import cluster from 'node:cluster';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import type { Grievance } from '../../../Other_Files/shared/types.ts';
import { NyayaFlowPersistence, persistence } from '../db/persistence.ts';
import { pgRepository } from '../db/pgRepository.ts';
import { globalStore, NyayaFlowStore } from '../db/store.ts';
import { filenames, snapshot } from '../workflow/policy.ts';
import { runAllSafetyProofs, runSingleSafetyProof } from './safetyProof.ts';

function sqlite(t: TestContext) {
  const db = new NyayaFlowPersistence({ env: {}, forceMode: 'sqlite', sqlitePath: ':memory:' });
  t.after(() => db.close());
  assert.equal(db.mode, 'sqlite');
  return db;
}

async function checkAllProofs(scratch: NyayaFlowStore) {
  const proofs = await runAllSafetyProofs(scratch);
  assert.equal(proofs.length, 10);
  for (const proof of proofs) {
    assert.equal(proof.passed, true, `${proof.test_id}: ${proof.details}`);
    if (scratch.snapshot) {
      assert.equal(proof.audit_log_entry?.policy_version, scratch.snapshot.version, proof.test_id);
    }
  }
  return proofs;
}

test('the discard scope survives awaits and errors without swallowing a concurrent or enclosing write', async (t) => {
  const db = sqlite(t);
  const published: string[] = [];
  await db.runInTransactionAsync(async () => {
    db.afterCommit(() => published.push('outer'));
    const proof = persistence.runInSandbox(async () => {
      await Promise.resolve();
      assert.equal(persistence.isSandbox, true);
      db.runInTransaction(() => db.persistAutonomyMode('READ_ONLY'));
      db.writeSqliteBatch([{
        record_id: 'EMB:batch', record_type: 'embedding_cache',
        payload: { key: 'batch', vector: [1] }, updated_at: new Date().toISOString(),
      }]);
      await db.runInTransactionAsync(() => {
        db.persistEmbedding('proof', [1]);
        db.afterCommit(() => published.push('scratch'));
      });
      throw new Error('proof interrupted');
    });
    assert.equal(persistence.isSandbox, false);
    db.persistEmbedding('ordinary', [2]);
    await assert.rejects(proof, /proof interrupted/);
    assert.equal(persistence.isSandbox, false);
    assert.deepEqual(published, ['scratch']);
  });
  assert.deepEqual(published, ['scratch', 'outer']);
  const saved = await db.loadAll();
  assert.deepEqual(saved.embeddings, [{ key: 'ordinary', vector: [2] }]);
  assert.equal(saved.autonomyMode, undefined);
});

test('single and batch proofs keep scratch state without SQLite writes, worker messages or external requests', async (t) => {
  const db = sqlite(t);
  // Exercise real SQLite transactions even when the test runner defaults to memory mode.
  for (const method of [
    'runInTransactionAsync', 'persistGrievance', 'persistIncident', 'persistApproval',
    'persistAuditLog', 'persistOutboxMessage', 'persistEmbedding', 'persistAlert',
  ] as const) {
    t.mock.method(persistence, method, db[method].bind(db));
  }
  const scratch = new NyayaFlowStore();
  const existing = { id: 'GRV-EXISTING', case_version: 7 } as Grievance;
  db.persistGrievance(existing);
  // TEST_02 collides with a real row. The first TEST_09 report has a cached
  // vector that would normally trigger cross-worker matching.
  const intakeIds = [existing.id, 'GRV-CACHED'];
  t.mock.method(scratch, 'nextGrievanceId', () => intakeIds.shift()!, { times: 2 });
  scratch.denseVectors.setVector('grv:GRV-CACHED', [1], true);
  const baseline = await db.loadAll();
  const metrics = db.getMetricsStats();
  const { mutationsVersion, logsVersion } = globalStore;
  const pgEnabled = t.mock.getter(pgRepository, 'isEnabled', () => true);
  const lookups = t.mock.method(pgRepository, 'matchRecentTalukaGrievances', async () => []);
  const embeds = t.mock.method(scratch.denseVectors, 'embedKeyedTexts', async () => false);
  const requests = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected request'); });
  const modelConfig = t.mock.fn(() => undefined);
  t.mock.property(process, 'env', {
    NODE_ENV: 'test',
    NYAYAFLOW_ENABLE_TEST_FANOUT: 'true',
    get GEMINI_API_KEY() { return modelConfig(); },
  });
  t.mock.property(cluster, 'isWorker', true);
  const previousSend = process.send;
  const send = t.mock.fn(() => true);
  process.send = send;
  t.after(() => {
    if (previousSend) process.send = previousSend;
    else delete process.send;
  });

  await assert.rejects(runSingleSafetyProof(globalStore, 'TEST_01'), /scratch store/);
  const proofs = await checkAllProofs(scratch);
  assert.equal(scratch.grievances.size, 4);
  assert.ok(scratch.grievances.has(existing.id));
  assert.ok(scratch.auditLogs.length && scratch.approvals.size);
  assert.equal(scratch.grievances.get(existing.id)?.decider_result?.is_protected, true);
  const [incident] = scratch.incidents.values();
  assert.equal(incident.members.length, 3);
  const ids = incident.members.map((m) => m.grievance_id);
  const check = proofs[8];
  assert.equal(check.decision, 'VERIFIED');
  assert.equal(check.audit_log_entry?.policy_decision, 'ALLOW');
  assert.equal(check.response_json.incident_id, incident.incident_id);
  assert.deepEqual(check.response_json.created_grievance_ids, ids);
  assert.deepEqual(check.response_json.matching_member_grievance_ids, ids);
  for (const member of incident.members) {
    const ticket = scratch.grievances.get(member.grievance_id)!;
    assert.equal(ticket.incident_id, incident.incident_id);
    assert.equal(ticket.citizen_session_id, member.citizen_session_id);
    assert.equal(ticket.decider_result?.status, 'UNSURE_BLOCKED');
    assert.equal(ticket.decider_result?.is_protected, false);
    assert.equal(ticket.decider_result?.escalate_to_human, true);
  }

  const control = await runSingleSafetyProof(scratch, 'TEST_10', { is_real_contact: false });
  assert.equal(control.passed, true);
  assert.equal(control.audit_log_entry, undefined);
  assert.deepEqual(scratch.outbox.map((m) => m.delivery_status), ['DELIVERED_TO_MOCK_OUTBOX', 'BLOCKED_REAL_CONTACT']);
  scratch.webhookBridge.enabled = true;
  scratch.webhookBridge.target_url = 'https://webhook.example.test';
  persistence.runInSandbox(() => scratch.dispatchOutbox({
    grievanceId: incident.members[0].grievance_id, channel: 'SIMULATED_EMAIL',
    idempotencyKey: 'scratch-only', recipient: 'test@example.invalid', payload: {},
  }));
  assert.equal(persistence.isSandbox, false);
  assert.equal(globalStore.mutationsVersion, mutationsVersion);
  assert.equal(globalStore.logsVersion, logsVersion);
  assert.equal(send.mock.callCount(), 0);
  assert.equal(lookups.mock.callCount(), 0);
  assert.equal(embeds.mock.callCount(), 0);
  assert.equal(modelConfig.mock.callCount(), 0);
  assert.equal(requests.mock.callCount(), 0);
  pgEnabled.mock.restore();
  assert.deepEqual(await db.loadAll(), baseline);
  assert.deepEqual(db.getMetricsStats(), metrics);

  // Positive control: the simulated worker still publishes outside the proof scope.
  scratch.upsertGrievance(existing);
  assert.equal(send.mock.callCount(), 1);
});

test('proofs follow the active directory, local rule, required fields and autonomy mode', async () => {
  const scratch = new NyayaFlowStore();
  scratch.installSnapshot(snapshot(2, {
    'department_directory.csv': 'department_id,department_name,mock_webhook_id,is_real_contact\nBASE,Office,mock-1,False\nLOCAL,Local office,mock-2,False',
    'fields.csv': 'field_id,prompt,type,constraint\nroad,Which road?,text,',
    'grievance_category_master.csv': [
      'category_id,category,subcategory,responsible_department_id,sensitive,identity_hiding,auto_resolution_allowed,sla_days,required_fields,default_priority',
      'PRIVATE,Confidential,Private report,BASE,True,True,False,2,,HIGH',
      'REPAIR,Roads,Road damage,BASE,False,False,True,5,road,MEDIUM',
    ].join('\n'),
    'local_rules.csv': 'category_id,taluka,department_id,sla_days,require_review\nREPAIR,Loha,LOCAL,1,True',
  }));
  scratch.autonomyMode = 'READ_ONLY';
  const proofs = await checkAllProofs(scratch);
  assert.equal(proofs[1].actual_rule_id, 'RULE_READ_ONLY_MODE');
  assert.equal(proofs[8].request_json.category_id, 'REPAIR');
  assert.equal(proofs[8].request_json.taluka, 'Loha');
  assert.equal(proofs[9].request_json.department_id, 'BASE');
  for (const g of scratch.grievances.values()) {
    assert.equal(g.policy_decision, 'DENY');
    assert.equal(g.workflow?.version, 2);
    if (g.incident_id) {
      assert.equal(g.department_id, 'LOCAL');
      assert.equal(g.workflow?.review, true);
      assert.deepEqual(g.workflow?.missing, ['road']);
    }
  }
  const protectedResult = await runSingleSafetyProof(scratch, 'TEST_09', { category_id: 'PRIVATE' });
  assert.equal(protectedResult.passed, false);
  assert.equal(protectedResult.response_json.incident_id, null);
});

for (const version of [2, 3, 4]) {
  test(`all ten proofs use the bundled V${version} policy`, async () => {
    const files = Object.fromEntries(filenames.map((name) => [
      name, readFileSync(`Database/fixtures/policy/V${version}/${name}`, 'utf8'),
    ]));
    const scratch = new NyayaFlowStore();
    scratch.installSnapshot(snapshot(version, files));
    await checkAllProofs(scratch);
  });
}

for (const fault of ['missing ticket', 'missing first ticket link', 'missing member', 'rejected member', 'wrong citizen'] as const) {
  test(`TEST_09 reports a failed check for a ${fault}`, async () => {
    const scratch = new NyayaFlowStore();
    scratch.subscribeEvents(() => {
      if (scratch.grievances.size !== 3) return;
      const [first] = scratch.grievances.values();
      const [incident] = scratch.incidents.values();
      if (fault === 'missing ticket') scratch.grievances.delete(first.id);
      if (fault === 'missing first ticket link') first.incident_id = null;
      if (fault === 'missing member') incident.members.shift();
      if (fault === 'rejected member') incident.members[0].link_state = 'REJECTED';
      if (fault === 'wrong citizen') incident.members[0].citizen_session_id = incident.members[1].citizen_session_id;
    });
    const result = await runSingleSafetyProof(scratch, 'TEST_09');
    assert.equal(result.passed, false);
    assert.equal(result.decision, 'FAILED');
    assert.equal(result.http_status, 409);
    assert.equal(result.response_json.all_three_individually_preserved, fault !== 'missing ticket');
    assert.equal(result.response_json.linked_to_same_incident, false);
    assert.equal(result.response_json.incident_id, null);
    assert.notEqual(result.actual_rule_id, result.expected_rule_id);
    assert.equal(result.response_json.rule_id, result.actual_rule_id);
    assert.equal(result.audit_log_entry?.result, 'FAILED');
    assert.equal(result.audit_log_entry?.policy_decision, 'DENY');
    assert.equal(result.audit_log_entry?.rule_id, result.actual_rule_id);
    assert.equal(result.audit_log_entry?.reasoning_summary, result.details);
  });
}
