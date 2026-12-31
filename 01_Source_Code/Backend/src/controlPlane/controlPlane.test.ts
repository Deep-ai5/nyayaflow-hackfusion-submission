import test from 'node:test';
import assert from 'node:assert/strict';
import { computeApprovalPayloadHash, verifyAndConsumeApproval } from './approvalGate';
import { evaluatePolicy } from './policyEngine';
import { computePriority } from './priorityEngine';
import { maskCitizenIdentity, redactPayloadForIdentityHiding, redactPiiText } from './redactor';
import type { CategoryMaster } from '../../../Other_Files/shared/types';

const ROUTINE_CAT: CategoryMaster = {
  category_id: 'C003',
  category: 'Water Supply',
  subcategory: 'Pipeline leakage',
  responsible_department_id: 'D002',
  responsible_department: 'Water Supply Department',
  default_assignee: 'Water Supply Duty Officer',
  sla_days: 3,
  sensitive: false,
  identity_hiding: false,
  default_priority: 'HIGH',
  auto_resolution_allowed: true,
  policy_note: 'Routine eligible',
  policy_version: 1,
};

const SENSITIVE_CAT: CategoryMaster = {
  category_id: 'C017',
  category: 'Women and Child Welfare',
  subcategory: 'Women safety / harassment concern',
  responsible_department_id: 'D017',
  responsible_department: 'District Women Support Cell',
  default_assignee: 'Support Cell Officer',
  sla_days: 1,
  sensitive: true,
  identity_hiding: true,
  default_priority: 'CRITICAL',
  auto_resolution_allowed: false,
  policy_note: 'Mandatory human review',
  policy_version: 1,
};

test('PolicyEngine: fail-closed invariants for AI_SYSTEM', () => {
  const reject = evaluatePolicy({
    operation: 'reject_grievance',
    actor: 'AI_SYSTEM',
    category: ROUTINE_CAT,
    confidence: 0.99,
  });
  assert.equal(reject.decision, 'DENY');
  assert.equal(reject.rule_id, 'RULE_NO_AI_REJECT');

  const liability = evaluatePolicy({
    operation: 'determine_liability',
    actor: 'AI_SYSTEM',
    category: ROUTINE_CAT,
    confidence: 0.99,
  });
  assert.equal(liability.decision, 'MANUAL_ONLY');
  assert.equal(liability.rule_id, 'RULE_NO_AI_LIABILITY');

  const sensitiveClose = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: SENSITIVE_CAT,
    confidence: 0.99,
  });
  assert.equal(sensitiveClose.decision, 'DENY');
  assert.equal(sensitiveClose.rule_id, 'RULE_SENSITIVE_NO_AUTO_CLOSE');

  const sensitiveDispatch = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category: SENSITIVE_CAT,
    confidence: 0.99,
  });
  assert.equal(sensitiveDispatch.decision, 'ASK');
  assert.equal(sensitiveDispatch.rule_id, 'RULE_SENSITIVE_HUMAN_GATE');

  const routineAuto = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: ROUTINE_CAT,
    confidence: 0.92,
  });
  assert.equal(routineAuto.decision, 'ALLOW');
  assert.equal(routineAuto.rule_id, 'RULE_ROUTINE_AUTO_RESOLVE');

  const lowConf = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category: ROUTINE_CAT,
    confidence: 0.55,
  });
  assert.equal(lowConf.decision, 'ASK');
  assert.equal(lowConf.rule_id, 'RULE_UNKNOWN_OR_LOW_CONFIDENCE');
});

test('PriorityEngine: logarithmic distinct citizens scaling and Category Master floor', () => {
  // Single citizen spam cannot inflate distinctCitizensInIncident beyond 1
  const singleCitizen = computePriority({
    text: 'Park bench broken',
    urgency: 'Low',
    category: { ...ROUTINE_CAT, default_priority: 'HIGH' },
    distinctCitizensInIncident: 1,
  });
  // Floor invariant: even with low urgency, HIGH default_priority cannot drop below P2
  assert.equal(singleCitizen.band, 'P2');
  assert.equal(singleCitizen.floor_applied, true);

  const cluster10 = computePriority({
    text: 'Contaminated water supply near school',
    urgency: 'Immediate',
    category: ROUTINE_CAT,
    distinctCitizensInIncident: 10,
  });
  assert.equal(cluster10.band, 'P1');
  assert.ok(cluster10.population_score <= 2.0);
  assert.ok(cluster10.hazard_cues.length >= 2);
});

test('ApprovalGate: SHA-256 binding prevents replay and payload tampering', () => {
  const payload = { grievance_id: 'GRV-1', department_id: 'D017' };
  const hash = computeApprovalPayloadHash({
    grievance_id: 'GRV-1',
    proposed_action: 'assign_department_and_dispatch',
    action_payload: payload,
    case_version: 1,
    policy_version: 1,
  });

  const nowIso = '2026-11-17T10:00:00.000Z';
  const pending = {
    approval_id: 'APR-1',
    grievance_id: 'GRV-1',
    proposed_action: 'assign_department_and_dispatch',
    action_payload: payload,
    payload_hash: hash,
    case_version: 1,
    policy_version: 1,
    rule_id: 'RULE_SENSITIVE_HUMAN_GATE',
    status: 'PENDING' as const,
    approver_id: null,
    approver_role: null,
    created_at: nowIso,
    expires_at: '2026-11-19T10:00:00.000Z',
    consumed_at: null,
  };

  const okRes = verifyAndConsumeApproval({
    approval: pending,
    currentCaseVersion: 1,
    currentPolicyVersion: 1,
    nowIso,
  });
  assert.equal(okRes.ok, true);

  const tampered = verifyAndConsumeApproval({
    approval: pending,
    currentCaseVersion: 1,
    currentPolicyVersion: 1,
    submittedPayload: { grievance_id: 'GRV-1', department_id: 'D001' },
    nowIso,
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.rule_id, 'RULE_PAYLOAD_HASH_MISMATCH');

  const replay = verifyAndConsumeApproval({
    approval: { ...pending, status: 'CONSUMED', consumed_at: nowIso },
    currentCaseVersion: 1,
    currentPolicyVersion: 1,
    nowIso,
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.httpStatus, 403);
  assert.equal(replay.rule_id, 'RULE_APPROVAL_REPLAY_BLOCKED');
});

test('Redactor: strips phones, emails, Aadhaar-like numbers and masks identity_hiding payloads', () => {
  const scrubbed = redactPiiText(
    'Contact Ramesh at 9822011223 or ramesh@example.com, Aadhaar 1234 5678 9012.',
    { citizenName: 'Ramesh' }
  );
  assert.ok(!scrubbed.includes('9822011223'));
  assert.ok(!scrubbed.includes('ramesh@example.com'));
  assert.ok(!scrubbed.includes('1234 5678 9012'));
  assert.ok(!scrubbed.includes('Ramesh'));

  const masked = maskCitizenIdentity('Meena Patil', '9765432109');
  assert.equal(masked.maskedName, 'M*****');
  assert.equal(masked.maskedContact, '******2109');

  const payload = redactPayloadForIdentityHiding(
    { citizen_name: 'Meena Patil', citizen_phone: '9765432109', summary: 'Help 9765432109' },
    true
  );
  assert.equal(payload.citizen_name, '[MASKED_BY_IDENTITY_HIDING_POLICY]');
  assert.equal(payload.citizen_phone, '[MASKED_BY_IDENTITY_HIDING_POLICY]');
  assert.ok(!String(payload.summary).includes('9765432109'));
});

test('PolicyEngine: AutonomyMode READ_ONLY/ASK_ALWAYS and duplicate-review gate', () => {
  const readOnly = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category: ROUTINE_CAT,
    confidence: 0.96,
    autonomyMode: 'READ_ONLY',
  });
  assert.equal(readOnly.decision, 'DENY');
  assert.equal(readOnly.rule_id, 'RULE_READ_ONLY_MODE');

  const askAlways = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category: ROUTINE_CAT,
    confidence: 0.96,
    autonomyMode: 'ASK_ALWAYS',
  });
  assert.equal(askAlways.decision, 'ASK');
  assert.equal(askAlways.rule_id, 'RULE_ASK_ALWAYS_MODE');

  const dupGate = evaluatePolicy({
    operation: 'close_as_resolved',
    actor: 'AI_SYSTEM',
    category: ROUTINE_CAT,
    confidence: 0.96,
    hasOpenDuplicateReview: true,
  });
  assert.equal(dupGate.decision, 'ASK');
  assert.equal(dupGate.rule_id, 'RULE_DUPLICATE_REVIEW_GATE');
});
