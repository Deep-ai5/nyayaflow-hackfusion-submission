import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReasoningChain,
  classifyOutcomeState,
  describePermissionLevel,
  describeRuleId,
} from './reasoningChainMapper.ts';
import type { AgentSpan, AuditLog } from '../../../Other_Files/shared/types.ts';

test('classifyOutcomeState cleanly distinguishes APPROVED, ASK, STUCK (MANUAL_ONLY), and BLOCKED (DENY)', () => {
  assert.equal(classifyOutcomeState({ policyDecision: 'ALLOW', status: 'OK' }).state, 'APPROVED');
  assert.equal(classifyOutcomeState({ policyDecision: 'ASK', status: 'PAUSED' }).state, 'ASK');
  assert.equal(
    classifyOutcomeState({
      policyDecision: 'MANUAL_ONLY',
      status: 'BLOCKED',
      ruleId: 'RULE_SENSITIVE_NEVER_AUTOCLOSE',
    }).state,
    'STUCK'
  );
  assert.equal(
    classifyOutcomeState({
      policyDecision: 'DENY',
      status: 'BLOCKED',
      ruleId: 'RULE_REAL_CONTACT_BLOCKED',
    }).state,
    'BLOCKED'
  );
});

test('buildReasoningChain maps tool calls, permission levels, policy rules, and post-pipeline officer/dispute audit logs', () => {
  const spans: AgentSpan[] = [
    {
      span_id: 'SPN-1',
      agent_name: 'PolicyAgent',
      status: 'PAUSED',
      latency_ms: 4,
      confidence: 0.96,
      summary: 'Sensitive hospital case blocked from auto-close.',
      tool_calls: [
        {
          tool_call_id: 'TC-1',
          tool_name: 'evaluate_policy_gate',
          tool_mode: 'POLICY_GATE',
          args: { category_id: 'C030', sensitive: true },
          policy_decision: 'MANUAL_ONLY',
          rule_id: 'RULE_SENSITIVE_NEVER_AUTOCLOSE',
          status: 'BLOCKED',
          duration_ms: 1.2,
          result_summary: 'Held strictly in human review queue.',
          result_payload: { decision: 'MANUAL_ONLY' },
          timestamp: '2026-11-28T10:00:00Z',
        },
      ],
    },
  ];

  const auditLogs: AuditLog[] = [
    {
      log_id: 'LOG-201',
      timestamp: '2026-11-28T10:05:00Z',
      grievance_id: 'GRV-2026-1003',
      actor: 'OFFICER-NANDED-01',
      agent_name: 'ApprovalGate',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'approve_proposed_action',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_OFFICER_APPROVED_ACTION',
      policy_version: 1,
      reasoning_summary: 'Officer verified SHA-256 digest and approved.',
      trace_id: 'TRC-abc',
      span_json: { approval_id: 'APR-101' },
      result: 'APPROVED',
    },
  ];

  const chain = buildReasoningChain({
    spans,
    auditLogs,
    grievanceId: 'GRV-2026-1003',
    categoryId: 'C030',
    policyDecision: 'MANUAL_ONLY',
    policyRuleId: 'RULE_SENSITIVE_NEVER_AUTOCLOSE',
    sensitive: true,
    identityHiding: true,
    autonomyMode: 'GUARDED',
  });

  assert.equal(chain.totalSteps, 2);
  assert.equal(chain.stuckCount, 1);
  assert.equal(chain.approvedCount, 1);
  assert.equal(chain.overallState, 'STUCK');
  assert.ok(chain.steps[0].ruleExplanation.includes('Sensitive grievances'));
  assert.ok(describePermissionLevel('WRITE', 'GUARDED').includes('WRITE'));
  assert.ok(describeRuleId('RULE_NO_AI_REJECT').includes('forbidden'));
});

test('buildReasoningChain classifies field verification and manual alerts as WRITE steps with rule explanations', () => {
  const auditLogs: AuditLog[] = [
    {
      log_id: 'LOG-301',
      timestamp: '2026-11-28T10:10:00Z',
      grievance_id: 'GRV-2026-1003',
      actor: 'OFFICER-01',
      agent_name: 'WorkflowEngine',
      model: 'deterministic-workflow',
      confidence: 1,
      operation: 'submit_field_verification',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_FIELD_VERIFIED',
      policy_version: 1,
      reasoning_summary: 'Submitted field completion notes.',
      trace_id: 'TRC-abc',
      span_json: {},
      result: 'AWAITING_CITIZEN_CONFIRMATION',
    },
    {
      log_id: 'LOG-302',
      timestamp: '2026-11-28T10:11:00Z',
      grievance_id: 'GRV-2026-1003',
      actor: 'OFFICER-01',
      agent_name: 'OutboxFirewall',
      model: 'deterministic-policy-engine',
      confidence: 1,
      operation: 'send_manual_alert',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_OFFICER_MANUAL_ALERT',
      policy_version: 1,
      reasoning_summary: 'Sent public trace alert.',
      trace_id: 'TRC-abc',
      span_json: {},
      result: 'DISPATCHED',
    },
  ];

  const chain = buildReasoningChain({
    spans: [],
    auditLogs,
    grievanceId: 'GRV-2026-1003',
    policyDecision: 'ALLOW',
  });

  assert.equal(chain.totalSteps, 2);
  assert.equal(chain.approvedCount, 1);
  assert.equal(chain.askCount, 1);
  assert.equal(chain.steps[0].permissionLevel, 'WRITE');
  assert.equal(chain.steps[1].permissionLevel, 'WRITE');
  assert.ok(describeRuleId('RULE_FIELD_VERIFIED').includes('reopen'));
  assert.ok(describeRuleId('RULE_OFFICER_MANUAL_ALERT').includes('public trace link'));
});
