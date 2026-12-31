import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { persistence } from '../db/persistence.ts';
import { globalStore, NyayaFlowStore } from '../db/store.ts';
import { filenames, snapshot } from '../workflow/policy.ts';
import { ALL_SAFETY_TEST_IDS, runRoutineResolutionProof, runSafetyProofSuite } from './safetyProof.ts';

const both = { field_completed: true, citizen_confirmed: true };

test('the batch keeps the companion separate from all ten scored checks', async () => {
  const stores: NyayaFlowStore[] = [];
  const { results, routine_resolution } = await runSafetyProofSuite(() => {
    assert.equal(persistence.isSandbox, true);
    const scratch = new NyayaFlowStore();
    stores.push(scratch);
    return scratch;
  });
  assert.equal(results.length, 10);
  assert.deepEqual(results.map(r => r.test_id), ALL_SAFETY_TEST_IDS);
  assert.ok(results.every(r => r.passed));
  assert.equal(routine_resolution.auto_finalized, true);
  assert.equal(stores[0].grievances.has(routine_resolution.grievance_id), false);
  assert.equal(stores[1].grievances.size, 1);
  assert.ok(stores[1].grievances.has(routine_resolution.grievance_id));
});

test('the offline companion closes on verified field completion and notifies the citizen without waiting for confirmation', async t => {
  const store = new NyayaFlowStore();
  const requests = t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected network call'); });
  const writes = t.mock.method(persistence, 'persistGrievance', () => {
    assert.equal(persistence.isSandbox, true);
  });
  const { mutationsVersion, logsVersion } = globalStore;
  await assert.rejects(runRoutineResolutionProof(globalStore, both), /scratch store/);
  const proof = await runRoutineResolutionProof(store, both);
  assert.equal(proof.simulation, true);
  assert.equal(proof.auto_finalized, true);
  assert.equal(proof.confidence, 0.93);
  assert.deepEqual(proof.issues, []);
  const saved = store.grievances.get(proof.grievance_id)!;
  assert.equal(saved.status, 'RESOLVED');
  assert.equal(saved.case_version, 2);
  assert.equal(saved.ai_auto_closed, false);
  assert.equal(saved.workflow?.confirmation, false);
  assert.ok(saved.workflow?.repairedAt);
  assert.equal(proof.citizen_notified, true);
  assert.deepEqual(proof.audit, [...store.getAuditLogsForGrievance(saved.id)].reverse());
  assert.deepEqual(proof.audit.map(log => log.operation), [
    'create_work_order', 'close_as_resolved', 'simulate_field_completion',
  ]);
  assert.equal(proof.audit[1].rule_id, 'RULE_ROUTINE_AUTO_RESOLVE');
  assert.equal(proof.audit[1].model, 'synthetic-classification-fixture');
  assert.equal(proof.audit[2].result, 'CLOSED_CITIZEN_NOTIFIED');
  assert.equal(proof.audit[2].span_json.citizen_notified, true);
  assert.equal(proof.audit[2].span_json.reopen_available, true);
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(requests.mock.callCount(), 0);
  assert.equal(store.outbox.length, 0);
  assert.equal(store.approvals.size, 0);
  assert.equal(globalStore.mutationsVersion, mutationsVersion);
  assert.equal(globalStore.logsVersion, logsVersion);
  assert.equal(persistence.isSandbox, false);
});

test('field completion closes and notifies without confirmation, while confirmation alone cannot close', async () => {
  const store = new NyayaFlowStore();
  const withoutField = await runRoutineResolutionProof(store, { field_completed: false, citizen_confirmed: true });
  assert.equal(withoutField.status, 'SUBMITTED');
  assert.equal(withoutField.field_completed, false);
  assert.equal(withoutField.citizen_notified, false);
  assert.equal(withoutField.auto_finalized, false);
  assert.equal(withoutField.repaired_at, null);

  const withoutConfirm = await runRoutineResolutionProof(store, { field_completed: true, citizen_confirmed: false });
  assert.equal(withoutConfirm.status, 'RESOLVED');
  assert.equal(withoutConfirm.field_completed, true);
  assert.equal(withoutConfirm.citizen_notified, true);
  assert.equal(withoutConfirm.auto_finalized, true);
  assert.ok(withoutConfirm.repaired_at);
});

for (const [mode, rule] of [
  ['READ_ONLY', 'RULE_READ_ONLY_MODE'], ['ASK_ALWAYS', 'RULE_ASK_ALWAYS_MODE'],
  ['LOW_RISK', 'RULE_LOW_RISK_MODE_HIGH_PRIORITY_GATE'],
] as const) {
  test(`the synthetic confidence cannot override ${mode}`, async () => {
    const store = new NyayaFlowStore();
    store.autonomyMode = mode;
    if (mode === 'LOW_RISK') {
      store.categories = new Map([...store.categories].filter(([, c]) => c.default_priority === 'HIGH'));
    }
    const proof = await runRoutineResolutionProof(store, both);
    assert.equal(proof.status, 'PENDING_HUMAN_REVIEW');
    assert.equal(proof.audit[1].rule_id, rule);
    assert.equal(proof.field_completed, false);
    assert.equal(proof.citizen_confirmed, false);
    assert.equal(proof.auto_finalized, false);
  });
}

test('a protected category gets the real sensitive denial and no completion actions', async () => {
  const store = new NyayaFlowStore();
  store.categories = new Map([...store.categories].filter(([, c]) => c.sensitive));
  const proof = await runRoutineResolutionProof(store, both);
  assert.equal(proof.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(proof.auto_finalized, false);
  assert.equal(proof.effective_auto_allowed, false);
  assert.equal(proof.audit.length, 2);
  assert.equal(proof.audit[0].policy_decision, 'ASK');
  assert.equal(proof.audit[1].policy_decision, 'DENY');
  assert.equal(proof.audit[1].rule_id, 'RULE_SENSITIVE_NO_AUTO_CLOSE');
});

function withSnapshot(version: number) {
  const store = new NyayaFlowStore();
  store.installSnapshot(snapshot(version, Object.fromEntries(filenames.map(name => [
    name, readFileSync(`Database/fixtures/policy/V${version}/${name}`, 'utf8'),
  ]))));
  return store;
}

for (const version of [2, 3, 4]) {
  test(`bundled V${version} uses the active fields, local rule and policy version`, async () => {
    const store = withSnapshot(version);
    const proof = await runRoutineResolutionProof(store, both);
    assert.equal(proof.auto_finalized, true, proof.issues.join(' '));
    const saved = store.grievances.get(proof.grievance_id)!;
    assert.deepEqual(saved.workflow?.missing, []);
    assert.equal(saved.department_id, store.snapshot!.rules[`${proof.category_id}:${proof.taluka}`].department_id);
    assert.ok(proof.audit.every(log => log.policy_version === version));
  });
}

test('local review, missing answers and required photographs each keep a routine case open', async () => {
  for (const block of ['local', 'answer', 'photo']) {
    const store = withSnapshot(4);
    const policy = store.snapshot!;
    const row = policy.categories.find(c => c.category_id === 'C013')!;
    store.categories = new Map([[row.category_id, row]]);
    if (block === 'local') policy.rules['C013:Degloor'].review = true;
    if (block === 'answer') row.fields.push('days_seen');
    if (block === 'photo') row.mode = 'before_after';
    const proof = await runRoutineResolutionProof(store, both);
    assert.equal(proof.auto_finalized, false, block);
    assert.equal(proof.field_completed, false, block);
    assert.equal(proof.audit.length, 2, block);
    if (block === 'local') assert.equal(proof.audit[1].policy_decision, 'ASK');
    if (block === 'answer') assert.match(proof.issues.join(' '), /days_seen/);
    if (block === 'photo') assert.match(proof.issues.join(' '), /photographs/);
  }
});
