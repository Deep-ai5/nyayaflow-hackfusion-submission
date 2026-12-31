import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Grievance } from '../../../Other_Files/shared/types.ts';
import { persistence } from '../db/persistence.ts';
import { globalStore as store } from '../db/store.ts';
import { applyPolicy, workflow } from '../workflow/cases.ts';
import { filenames, snapshot } from '../workflow/policy.ts';
import { executeLiveToolCall } from './liveVoiceBridge.ts';

const reporter = { userId: 'voice-reporter', role: 'CITIZEN' } as const;
const detail = 'submit_missing_detail';
const repair = 'confirm_or_dispute_resolution';
const answer = { field_key: 'days_seen', field_value: '2' };
const policy = snapshot(4, Object.fromEntries(filenames.map(f => [f, readFileSync(`Database/fixtures/policy/V4/${f}`, 'utf8')])));
store.installSnapshot(policy);

let serial = 0;
function ticket(followup = false) {
  const id = `GRV-VOICE-${++serial}`;
  const g: Grievance = {
    id, trace_id: `trace-${id}`, case_version: 7, citizen_session_id: reporter.userId,
    category_id: 'C001', department_id: 'D021', taluka: 'Nanded', submitted_at: '2026-01-01T00:00:00Z',
    due_at: '2026-01-04T00:00:00Z', priority_band: 'P3', priority_score: 1,
    priority_breakdown: { severity_score: 1, urgency_score: 1, population_score: 1, total_score: 1,
      band: 'P3', distinct_citizens: 1, hazard_cues: [], floor_applied: false, reasons: [] },
    citizen_name_masked: '', citizen_contact_masked: '', original_text: 'Pothole', normalized_english_query: 'Pothole',
    ai_summary: 'Pothole', language: 'en', category_name: 'Roads', subcategory_name: 'Potholes',
    department_name: 'Road Inspection Cell', locality: 'Market', landmark: null, urgency: 'Medium', sentiment: 'Neutral',
    confidence: 1, policy_rule_id: 'RULE_REQUIRED_DETAILS', sensitive: false, identity_hiding: false, ai_auto_closed: false,
    resolution_actor: null, resolution_notes: null, copilot_draft: null, incident_id: null, spans: [],
    status: followup ? 'PENDING_HUMAN_REVIEW' : 'IN_PROGRESS', policy_decision: followup ? 'ASK' : 'ALLOW',
  };
  if (followup) applyPolicy(g, policy, g.submitted_at, { landmark: 'Bus stop', access_blocked: false });
  else Object.assign(workflow(g), { version: policy.version, confirmation: true, note: 'Road patched', waitingSince: g.submitted_at });
  store.upsertGrievance(g);
  return g;
}

const call = (g: Grievance, action: string, args = {}) => executeLiveToolCall(
  action === 'answer' ? detail : repair,
  { grievance_id: g.id, version: g.case_version, ...(action === 'answer' ? answer : { action }), ...args }, 'en', reporter,
);

test('voice requires the reporter and the reviewed version for all three writes', async () => {
  for (const action of ['answer', 'confirm', 'dispute']) {
    const g = ticket(action === 'answer');
    const original = structuredClone(g);
    for (const principal of [null, { userId: 'other', role: 'CITIZEN' } as const, { userId: 'admin', role: 'ADMIN' } as const]) {
      const result = await executeLiveToolCall(action === 'answer' ? detail : repair,
        { grievance_id: g.id, version: 7, ...answer, action }, 'en', principal);
      assert.equal(result.ok, false);
      assert.equal(result.response.case_version, undefined);
    }
    for (const version of [undefined, 6, '7']) {
      const review = await call(g, action, { version });
      assert.equal(review.ok, false);
      assert.equal(review.response.case_version, 7);
    }
    assert.deepEqual(store.grievances.get(g.id), original);
    assert.equal(store.getAuditLogsForGrievance(g.id).length, 0);
  }
});

test('voice applies policy only to valid requested answers on an open case', async t => {
  const tx = t.mock.method(persistence, 'runInTransactionAsync');
  const g = ticket(true);
  for (const args of [{ field_key: 'landmark' }, { field_value: '0' }, { field_value: '2.5' }]) {
    assert.equal((await call(g, 'answer', args)).ok, false);
  }
  for (const status of ['DRAFT', 'RESOLVED'] as const) {
    const closed = ticket(true);
    closed.status = status;
    assert.equal((await call(closed, 'answer')).ok, false);
  }
  assert.equal(tx.mock.callCount(), 0);
  const saved = await call(g, 'answer');
  assert.equal(saved.ok, true, saved.summary);
  assert.deepEqual(saved.response.remaining_missing_fields, []);
  assert.deepEqual(tx.mock.calls[0].arguments[1]?.expectedCase, { id: g.id, version: 7 });
  const next = store.grievances.get(g.id)!;
  assert.equal(next.workflow?.answers.days_seen, 2);
  assert.equal(next.workflow?.waitingSince, undefined);
  assert.equal(store.approvals.get(next.workflow!.approvalId!)?.case_version, 8);
  assert.equal(store.getAuditLogsForGrievance(g.id)[0].operation, 'citizen_followup_answers');
  assert.equal((await call(next, 'answer')).ok, false);
});

test('voice refuses premature decisions, blocked closure and invalid dispute reasons', async () => {
  const g = ticket();
  g.workflow!.confirmation = false;
  for (const action of ['confirm', 'dispute']) assert.equal((await call(g, action)).ok, false);
  g.workflow!.confirmation = true;
  delete g.workflow!.note;
  assert.equal((await call(g, 'confirm')).ok, false);
  assert.equal((await call(g, 'dispute', { reason: 'x'.repeat(1001) })).ok, false);
  assert.equal(store.grievances.get(g.id)?.case_version, 7);
});

test('voice confirms and reopens through the audited workflows, with versioned retries', async t => {
  const tx = t.mock.method(persistence, 'runInTransactionAsync');
  const g = ticket();
  const confirmed = await call(g, 'confirm');
  assert.equal(confirmed.ok, true, confirmed.summary);
  const closed = store.grievances.get(g.id)!;
  assert.equal(closed.status, 'RESOLVED');
  assert.ok(closed.workflow?.repairedAt);
  assert.equal(closed.workflow?.confirmation, false);
  assert.equal(closed.workflow?.events.at(-1)?.lifecycle, 'closed');
  assert.equal((await call(closed, 'confirm')).ok, true);
  assert.equal((await call(g, 'dispute')).ok, false);
  const dispute = await call(closed, 'dispute', { reason: 'Road still damaged' });
  assert.equal(dispute.ok, true, dispute.summary);
  const reopened = store.grievances.get(g.id)!;
  assert.equal(reopened.status, 'REOPENED_DISPUTE');
  assert.equal(reopened.workflow?.level, 'Supervisor');
  assert.equal(reopened.workflow?.repairedAt, undefined);
  assert.equal((await call(reopened, 'dispute')).ok, true);
  assert.equal((await call(reopened, 'confirm')).ok, false);
  assert.deepEqual(tx.mock.calls.map(c => c.arguments[1]?.expectedCase), [{ id: g.id, version: 7 }, { id: g.id, version: 8 }]);
  assert.deepEqual(store.getAuditLogsForGrievance(g.id).map(a => a.operation), ['dispute_repair', 'confirm_resolution']);
  assert.equal(store.outboxByGrievance.get(g.id)?.length, 1);
  assert.equal((await call(ticket(), 'dispute')).ok, true);
});

test('failed voice writes publish no case, audit, approval or outbox changes', async t => {
  t.mock.method(persistence, 'persistGrievance', () => { throw Error('Concurrent case update'); });
  const approvals = store.approvals.size;
  for (const action of ['answer', 'confirm', 'dispute']) {
    const g = ticket(action === 'answer');
    const original = structuredClone(g);
    assert.equal((await call(g, action)).ok, false);
    assert.deepEqual(store.grievances.get(g.id), original);
    assert.equal(store.getAuditLogsForGrievance(g.id).length, 0);
    assert.equal(store.outboxByGrievance.has(g.id), false);
    assert.equal(store.approvals.size, approvals);
  }
});
