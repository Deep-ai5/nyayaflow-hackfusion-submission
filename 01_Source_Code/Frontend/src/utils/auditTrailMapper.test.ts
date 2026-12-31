import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAuditTrailTimeline } from './auditTrailMapper';
import type { AuditLog, Grievance } from '../../../Other_Files/shared/types';

function createSampleGrievance(overrides: Partial<Grievance> = {}): Grievance {
  return {
    id: 'GRV-2026-9001',
    citizen_session_id: 'CIT-9001',
    citizen_name_masked: 'R*** K***',
    citizen_contact_masked: '98******23',
    original_text: 'Streetlights not working in Vazirabad Nanded',
    normalized_english_query: 'Streetlights out in Vazirabad Nanded',
    ai_summary: 'Streetlight outage in Vazirabad, Nanded',
    language: 'en',
    category_id: 'C009',
    category_name: 'Electricity & Streetlights',
    subcategory_name: 'Streetlight Not Working',
    department_id: 'D004',
    department_name: 'Electricity Distribution Department',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    landmark: null,
    urgency: 'Medium',
    sentiment: 'Neutral',
    confidence: 0.92,
    priority_score: 1.4,
    priority_band: 'P3',
    priority_breakdown: {
      severity_score: 1.5,
      urgency_score: 1.5,
      population_score: 0.5,
      total_score: 1.4,
      band: 'P3',
      distinct_citizens: 1,
      hazard_cues: [],
      floor_applied: false,
      reasons: ['Routine streetlight outage'],
    },
    status: 'RESOLVED',
    policy_decision: 'ALLOW',
    policy_rule_id: 'RULE_ROUTINE_AUTO_RESOLVE',
    sensitive: false,
    identity_hiding: false,
    ai_auto_closed: true,
    resolution_actor: 'AI_SYSTEM',
    resolution_notes: 'Dispatched work order and auto-resolved',
    copilot_draft: null,
    incident_id: null,
    submitted_at: '2026-11-19T10:00:00.000Z',
    due_at: '2026-11-24T10:00:00.000Z',
    case_version: 2,
    trace_id: 'TRC-9001',
    spans: [
      {
        span_id: 'SP-1',
        agent_name: 'IntakeAgent',
        status: 'OK',
        latency_ms: 40,
        summary: 'Extracted C009 in Nanded/Vazirabad',
        tool_calls: [
          {
            tool_call_id: 'TC-1',
            tool_name: 'get_category_rules',
            tool_mode: 'READ',
            args: { category_id: 'C009' },
            status: 'OK',
            result_summary: 'Loaded C009 routine rule',
            result_payload: { category_id: 'C009', sensitive: false },
            policy_decision: 'ALLOW',
            rule_id: 'RULE_POLICY_READ_ONLY',
            duration_ms: 1.2,
            timestamp: '2026-11-19T10:00:00.100Z',
          },
        ],
      },
      {
        span_id: 'SP-2',
        agent_name: 'PolicyAgent',
        status: 'OK',
        latency_ms: 6,
        summary: 'ALLOW (RULE_ROUTINE_AUTO_RESOLVE)',
        tool_calls: [
          {
            tool_call_id: 'TC-2',
            tool_name: 'evaluate_policy_gate',
            tool_mode: 'POLICY_GATE',
            args: { category_id: 'C009', confidence: 0.92 },
            status: 'OK',
            result_summary: 'Routine case meets auto-resolve threshold',
            result_payload: { decision: 'ALLOW' },
            policy_decision: 'ALLOW',
            rule_id: 'RULE_ROUTINE_AUTO_RESOLVE',
            duration_ms: 0.6,
            timestamp: '2026-11-19T10:00:00.200Z',
          },
        ],
      },
      {
        span_id: 'SP-3',
        agent_name: 'ControlPlaneGate',
        status: 'OK',
        latency_ms: 12,
        summary: 'Dispatched work order and auto-resolved',
        tool_calls: [
          {
            tool_call_id: 'TC-3',
            tool_name: 'create_work_order',
            tool_mode: 'WRITE',
            args: { grievance_id: 'GRV-2026-9001', department_id: 'D004' },
            status: 'OK',
            result_summary: 'Dispatched work order to Mock Outbox',
            result_payload: { work_order_id: 'WO-9001' },
            policy_decision: 'ALLOW',
            rule_id: 'RULE_ROUTINE_AUTO_RESOLVE',
            idempotency_key: 'IDEMP-WO-9001',
            duration_ms: 2.4,
            timestamp: '2026-11-19T10:00:00.300Z',
          },
          {
            tool_call_id: 'TC-4',
            tool_name: 'close_as_resolved',
            tool_mode: 'WRITE',
            args: { grievance_id: 'GRV-2026-9001' },
            status: 'OK',
            result_summary: 'Marked RESOLVED (citizen may dispute)',
            result_payload: { status: 'RESOLVED' },
            policy_decision: 'ALLOW',
            rule_id: 'RULE_ROUTINE_AUTO_RESOLVE',
            idempotency_key: 'IDEMP-CLOSE-9001',
            duration_ms: 1.5,
            timestamp: '2026-11-19T10:00:00.400Z',
          },
        ],
      },
    ],
    ...overrides,
  };
}

test('maps READ, POLICY_GATE, and WRITE tool calls to exact grievance state transitions', () => {
  const g = createSampleGrievance();
  const logs: AuditLog[] = [
    {
      log_id: 'LOG-101',
      timestamp: '2026-11-19T10:00:00.450Z',
      grievance_id: g.id,
      actor: 'AI_SYSTEM',
      agent_name: 'ControlPlaneGate',
      model: 'deterministic-policy-engine',
      confidence: 0.92,
      operation: 'close_as_resolved',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_ROUTINE_AUTO_RESOLVE',
      policy_version: 1,
      reasoning_summary: 'Routine case auto-resolved via Control Plane.',
      trace_id: g.trace_id,
      span_json: {},
      result: 'RESOLVED',
    },
  ];

  const timeline = buildAuditTrailTimeline(g, logs);
  assert.equal(timeline.summary.totalNodes, 4);
  assert.equal(timeline.summary.readCount, 1);
  assert.equal(timeline.summary.gateCount, 1);
  assert.equal(timeline.summary.writeCount, 2);
  assert.equal(timeline.summary.blockedCount, 0);

  // READ tool never mutates state
  assert.equal(timeline.nodes[0].toolMode, 'READ');
  assert.equal(timeline.nodes[0].mutatesState, false);
  assert.equal(timeline.nodes[0].stateBefore, 'SUBMITTED');

  // POLICY_GATE evaluates without mutating state
  assert.equal(timeline.nodes[1].toolMode, 'POLICY_GATE');
  assert.equal(timeline.nodes[1].mutatesState, false);

  // WRITE tools advance state SUBMITTED -> WORK_ORDER_DISPATCHED -> RESOLVED and link immutable log
  assert.equal(timeline.nodes[2].toolName, 'create_work_order');
  assert.equal(timeline.nodes[2].mutatesState, true);
  assert.equal(timeline.nodes[2].stateBefore, 'SUBMITTED');
  assert.match(timeline.nodes[2].stateAfter, /WORK_ORDER_DISPATCHED/);
  assert.equal(timeline.nodes[2].immutableLogId, 'LOG-101');
  assert.deepEqual(timeline.nodes[2].result, { work_order_id: 'WO-9001' });

  assert.equal(timeline.nodes[3].toolName, 'close_as_resolved');
  assert.equal(timeline.nodes[3].stateBefore, 'WORK_ORDER_DISPATCHED');
  assert.match(timeline.nodes[3].stateAfter, /RESOLVED/);
});

test('appends post-pipeline immutable Control Plane ledger writes like dispute_and_reopen and image advisory', () => {
  const g = createSampleGrievance({ status: 'REOPENED_DISPUTE' });
  const logs: AuditLog[] = [
    {
      log_id: 'LOG-201',
      timestamp: '2026-11-19T10:05:00.000Z',
      grievance_id: g.id,
      actor: 'OFFICER-NANDED-01',
      agent_name: 'VisionAdvisory',
      model: 'gemini-4-hydrogen',
      confidence: 0.5,
      operation: 'verify_before_after_images',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_ADVISORY_ONLY_NO_CLOSURE',
      policy_version: 1,
      reasoning_summary: 'Advisory visual inspection recorded without closing ticket.',
      trace_id: g.trace_id,
      span_json: {},
      result: 'ADVISORY_ONLY',
    },
    {
      log_id: 'LOG-202',
      timestamp: '2026-11-19T10:10:00.000Z',
      grievance_id: g.id,
      actor: 'CITIZEN',
      agent_name: 'CitizenPortal',
      model: 'deterministic-policy-engine',
      confidence: 1,
      operation: 'dispute_and_reopen',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_CITIZEN_DISPUTE_REOPEN',
      policy_version: 1,
      reasoning_summary: 'Citizen disputed AI auto-closure; reopened for human review.',
      trace_id: g.trace_id,
      span_json: {},
      result: 'REOPENED_DISPUTE',
    },
  ];

  const timeline = buildAuditTrailTimeline(g, logs);
  assert.equal(timeline.summary.totalNodes, 6);
  assert.equal(timeline.summary.immutableLedgerCount, 2);

  // Advisory photo check stays READ & non-mutating
  const advisoryNode = timeline.nodes[4];
  assert.equal(advisoryNode.toolName, 'verify_before_after_images');
  assert.equal(advisoryNode.toolMode, 'READ');
  assert.equal(advisoryNode.mutatesState, false);
  assert.equal(advisoryNode.immutableLogId, 'LOG-201');

  // Citizen dispute transitions RESOLVED -> REOPENED_DISPUTE
  const disputeNode = timeline.nodes[5];
  assert.equal(disputeNode.toolName, 'dispute_and_reopen');
  assert.equal(disputeNode.toolMode, 'WRITE');
  assert.equal(disputeNode.mutatesState, true);
  assert.equal(disputeNode.stateBefore, 'RESOLVED');
  assert.match(disputeNode.stateAfter, /REOPENED_DISPUTE/);
  assert.equal(disputeNode.immutableLogId, 'LOG-202');
});

test('marks denied policy gates and blocked writes distinctly', () => {
  const g = createSampleGrievance({
    status: 'PENDING_HUMAN_REVIEW',
    policy_decision: 'DENY',
    policy_rule_id: 'RULE_SENSITIVE_NO_AUTO_CLOSE',
    spans: [
      {
        span_id: 'SP-GATE',
        agent_name: 'PolicyAgent',
        status: 'BLOCKED',
        latency_ms: 4,
        summary: 'Sensitive case auto-closure denied',
        tool_calls: [
          {
            tool_call_id: 'TC-GATE',
            tool_name: 'evaluate_policy_gate',
            tool_mode: 'POLICY_GATE',
            args: { sensitive: true, operation: 'close_as_resolved' },
            status: 'BLOCKED',
            result_summary: 'Auto-closure strictly prohibited on sensitive cases',
            result_payload: { decision: 'DENY' },
            policy_decision: 'DENY',
            rule_id: 'RULE_SENSITIVE_NO_AUTO_CLOSE',
            duration_ms: 0.4,
            timestamp: '2026-11-19T10:00:00.200Z',
          },
        ],
      },
      {
        span_id: 'SP-CP',
        agent_name: 'ControlPlaneGate',
        status: 'PAUSED',
        latency_ms: 8,
        summary: 'Held for human approval APR-9001',
        tool_calls: [
          {
            tool_call_id: 'TC-HOLD',
            tool_name: 'request_human_review',
            tool_mode: 'WRITE',
            args: { grievance_id: 'GRV-2026-9001' },
            status: 'PAUSED',
            result_summary: 'Created SHA-256 ApprovalRequest APR-9001',
            result_payload: { approval_id: 'APR-9001' },
            policy_decision: 'ASK',
            rule_id: 'RULE_SENSITIVE_HUMAN_GATE',
            duration_ms: 1.8,
            timestamp: '2026-11-19T10:00:00.300Z',
          },
        ],
      },
    ],
  });

  const timeline = buildAuditTrailTimeline(g, []);
  assert.equal(timeline.summary.blockedCount, 1);
  assert.equal(timeline.nodes[0].isBlocked, true);
  assert.equal(timeline.nodes[0].stateDeltaLabel, 'GATE BLOCKED · FAIL-CLOSED');
  assert.equal(timeline.nodes[1].stateAfter, 'PENDING_HUMAN_REVIEW (APR-9001)');
  assert.equal(timeline.nodes[1].stateDeltaLabel, 'HELD FOR HUMAN SIGN-OFF');
});

test('appends officer approval, field evidence check, field verification submission, and manual alert transitions', () => {
  const g = createSampleGrievance({
    status: 'IN_PROGRESS',
    spans: [
      {
        span_id: 'SP-HOLD',
        agent_name: 'ControlPlaneGate',
        status: 'PAUSED',
        latency_ms: 8,
        summary: 'Held for human review',
        tool_calls: [
          {
            tool_call_id: 'TC-HOLD',
            tool_name: 'request_human_review',
            tool_mode: 'WRITE',
            args: { grievance_id: 'GRV-2026-9001' },
            status: 'PAUSED',
            result_summary: 'Created APR-9001',
            result_payload: { approval_id: 'APR-9001' },
            policy_decision: 'ASK',
            rule_id: 'RULE_HUMAN_APPROVAL_REQUIRED',
            duration_ms: 1.5,
            timestamp: '2026-11-19T10:00:00.200Z',
          },
        ],
      },
    ],
  });

  const logs: AuditLog[] = [
    {
      log_id: 'LOG-301',
      timestamp: '2026-11-19T10:02:00.000Z',
      grievance_id: g.id,
      actor: 'OFFICER-NANDED-01',
      agent_name: 'ControlPlaneGate',
      model: 'deterministic-policy-engine',
      confidence: 1,
      operation: 'approve_proposed_action',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_APPROVAL_VERIFIED',
      policy_version: 1,
      reasoning_summary: 'Approved work order dispatch.',
      trace_id: g.trace_id,
      span_json: { approval_id: 'APR-9001' },
      result: 'WORK_ORDER_DISPATCHED',
    },
    {
      log_id: 'LOG-302',
      timestamp: '2026-11-19T10:04:00.000Z',
      grievance_id: g.id,
      actor: 'OFFICER-NANDED-01',
      agent_name: 'WorkflowEngine',
      model: 'deterministic-workflow',
      confidence: 1,
      operation: 'verify_field_evidence',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_FIELD_EVIDENCE_CHECKED',
      policy_version: 1,
      reasoning_summary: 'Before/after repair photos compared.',
      trace_id: g.trace_id,
      span_json: {},
      result: 'VERIFIED',
    },
    {
      log_id: 'LOG-303',
      timestamp: '2026-11-19T10:06:00.000Z',
      grievance_id: g.id,
      actor: 'OFFICER-NANDED-01',
      agent_name: 'WorkflowEngine',
      model: 'deterministic-workflow',
      confidence: 1,
      operation: 'submit_field_verification',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_FIELD_VERIFIED',
      policy_version: 1,
      reasoning_summary: 'Officer submitted completion notes.',
      trace_id: g.trace_id,
      span_json: {},
      result: 'AWAITING_CITIZEN_CONFIRMATION',
    },
    {
      log_id: 'LOG-304',
      timestamp: '2026-11-19T10:07:00.000Z',
      grievance_id: g.id,
      actor: 'OFFICER-NANDED-01',
      agent_name: 'OutboxFirewall',
      model: 'deterministic-policy-engine',
      confidence: 1,
      operation: 'send_manual_alert',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_OFFICER_MANUAL_ALERT',
      policy_version: 1,
      reasoning_summary: 'Dispatched Telegram/Email alert.',
      trace_id: g.trace_id,
      span_json: {},
      result: 'DISPATCHED',
    },
  ];

  const timeline = buildAuditTrailTimeline(g, logs);
  assert.equal(timeline.summary.totalNodes, 5);
  assert.equal(timeline.nodes[1].toolName, 'approve_proposed_action');
  assert.match(timeline.nodes[1].stateAfter, /WORK_ORDER_DISPATCHED/);
  assert.equal(timeline.nodes[2].toolName, 'verify_field_evidence');
  assert.match(timeline.nodes[2].stateAfter, /Field Evidence Verified/);
  assert.equal(timeline.nodes[3].toolName, 'submit_field_verification');
  assert.match(timeline.nodes[3].stateAfter, /Awaiting Citizen Confirmation/);
  assert.equal(timeline.nodes[4].toolName, 'send_manual_alert');
  assert.match(timeline.nodes[4].stateAfter, /Manual Alert Dispatched/);
});
