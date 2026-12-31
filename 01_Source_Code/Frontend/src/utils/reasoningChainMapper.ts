import type {
  AgentSpan,
  AuditLog,
  ExpectedPipelineStage,
  PolicyDecision,
  ToolMode,
} from '../../../Other_Files/shared/types';
import { progressLabels, type ProgressStep } from '../../../Other_Files/shared/caseProgress';
import { caseLogsInOrder, ledgerMode } from './lifecycle';

export type StepOutcomeState = 'APPROVED' | 'ASK' | 'STUCK' | 'BLOCKED';

export interface ReasoningStepEntry {
  id: string;
  thoughtProse: string;
  commandLabel: string;
  agentName: string;
  toolName: string;
  permissionLevel: ToolMode;
  permissionDescription: string;
  policyDecision: PolicyDecision;
  outcomeState: StepOutcomeState;
  outcomeLabel: string;
  ruleId: string;
  ruleExplanation: string;
  policyReference: string;
  latencyMs: number;
  confidence?: number;
  idempotencyKey?: string;
  inputCommandPreview: string;
  inputJson: Record<string, unknown>;
  outputSummary: string;
  outputJson: Record<string, unknown>;
  retrievedCaseIds?: string[];
  timestamp?: string;
}

export interface ReasoningChainSummary {
  totalSteps: number;
  approvedCount: number;
  askCount: number;
  stuckCount: number;
  blockedCount: number;
  overallState: StepOutcomeState;
  overallLabel: string;
  steps: ReasoningStepEntry[];
}

const RULE_EXPLANATIONS: Record<string, string> = {
  RULE_READ_CATEGORY_MASTER: 'The category directory supplies department, safety and deadline rules.',
  RULE_RAG_ADVISORY_ONLY: 'Past cases provide supporting evidence. They cannot authorize a work order.',
  RULE_ZERO_SILENT_MERGE: 'Related reports can be grouped for review. Each complaint keeps its own ID.',
  RULE_PRIORITY_FLOOR_PRESERVED: 'The priority calculation respects the minimum urgency required by policy.',
  RULE_ROUTINE_AUTO_RESOLVE:
    'The category allows automatic dispatch and confidence met the 85% threshold. Field verification is still required for closure.',
  RULE_AUTO_ALLOWED:
    'Routine non-sensitive category verified against Category Master with high confidence (>= 0.85).',
  RULE_SENSITIVE_HUMAN_GATE:
    'Category Master marks sensitive=true. Hard invariant blocks auto-closure and routes strictly to authorized human officer review.',
  RULE_SENSITIVE_NEVER_AUTOCLOSE:
    'Non-negotiable Responsible AI Rule 01: Sensitive grievances can NEVER be auto-closed by AI_SYSTEM.',
  RULE_IDENTITY_HIDING_GATE:
    'Category Master marks identity_hiding=true. Complainant PII is masked and write actions require human officer approval.',
  RULE_HUMAN_APPROVAL_REQUIRED:
    'Automatic dispatch requires an eligible category and at least 85% confidence. This decision requires officer approval.',
  RULE_LOW_CONFIDENCE_HUMAN_REVIEW:
    'Extraction confidence is below 0.85 threshold; fail-closed Control Plane holds ticket in human queue.',
  RULE_ASK_ALWAYS_MODE:
    'District Control Plane is in ASK_ALWAYS autonomy mode — every write action pauses for explicit human approval.',
  RULE_READ_ONLY_MODE:
    'District Control Plane is in READ_ONLY mode — AI may only retrieve & draft, never mutate or dispatch.',
  RULE_LOW_RISK_PRIORITY_GATE:
    'LOW_RISK autonomy mode restricts autonomous execution to P3/P4 low-severity tickets; P1/P2 escalate to human approval.',
  RULE_DUPLICATE_CONFIRMATION_REQUIRED:
    'Related incident cluster detected; Control Plane preserves individual ticket IDs and asks officer to confirm grouping (zero silent merge).',
  RULE_UNMATCHED_CATEGORY_FAIL_CLOSED:
    'Complaint did not map cleanly to a known Category Master ID; Control Plane fails closed to manual officer classification.',
  RULE_READ_ONLY_GROUNDING:
    'Read-only retrieval/extraction operation; permitted without mutating grievance state or external contacts.',
  RULE_POLICY_EVALUATION:
    'Deterministic Category Master lookup (0 LLM calls); authoritative policy source of truth.',
  RULE_NO_AI_REJECT:
    'Responsible AI Rule 01: AI_SYSTEM is strictly forbidden from rejecting any citizen grievance.',
  RULE_NO_AI_LIABILITY:
    'Responsible AI Rule 01: AI_SYSTEM cannot determine legal liability.',
  RULE_REAL_CONTACT_BLOCKED:
    'Outbox Firewall blocked external dispatch because department is_real_contact=true.',
  RULE_CITIZEN_DISPUTE_REOPEN:
    'Citizen disputed resolution; Control Plane reopened ticket, elevated priority, and logged Closed-Loop Dispute Memory signal.',
  RULE_OFFICER_APPROVED_ACTION:
    'Human officer verified SHA-256 payload digest and approved the paused dispatch action.',
  RULE_APPROVAL_VERIFIED:
    'Approval verified. The officer approved the assignment and the work order was recorded.',
  RULE_OFFICER_REJECTED_PROPOSAL:
    'Human officer rejected AI proposal and routed ticket to manual officer handling.',
  RULE_OFFICER_CLASSIFIED:
    'Officer manually classified category and applied deterministic local SLA and escalation rules.',
  RULE_LEGACY_UNCLASSIFIED_RECOVERED: 'An officer classified a previously unassigned case for review.',
  RULE_HUMAN_AUTHORIZED: 'An officer updated the assignment or recorded the start of field work.',
  RULE_OFFICER_MANUAL_UPDATE:
    'Officer manually updated case progress or department routing under Control Plane audit.',
  RULE_POLICY_FOLLOWUP_RECEIVED: 'The citizen supplied requested details. The current policy was applied again.',
  RULE_FIELD_EVIDENCE: 'Before and after photos were compared. Uncertain or suspicious findings require independent review.',
  RULE_FIELD_EVIDENCE_CHECKED:
    'Before/after repair photos analyzed and recorded in the grievance workflow.',
  RULE_FIELD_REVIEW: 'A different supervisor reviewed and accepted the field evidence.',
  RULE_FIELD_EVIDENCE_APPROVED:
    'Supervisor reviewed and accepted field photo evidence for repair verification.',
  RULE_FIELD_COMPLETION: 'An officer verified the work, closed the ticket, and notified the citizen (reopen stays available).',
  RULE_FIELD_VERIFIED:
    'Officer submitted verified field completion. Closure was posted to the ticket with an option to reopen.',
  RULE_FIELD_INSPECTION: 'An officer reviewed a proposed preventive inspection for a recurring issue.',
  RULE_OFFICER_MANUAL_ALERT:
    'Officer dispatched a PII-redacted live alert via Telegram / Email with a public trace link.',
  RULE_CITIZEN_CONFIRMED:
    'Citizen confirmed the physical repair was completed; case closed cleanly.',
};

export function describeRuleId(ruleId: string): string {
  if (!ruleId) return 'Deterministic Control Plane policy check applied.';
  return (
    RULE_EXPLANATIONS[ruleId] ??
    `Deterministic Control Plane rule (${ruleId}) evaluated against Category Master source of truth.`
  );
}

export function describePermissionLevel(mode: ToolMode, autonomyMode = 'GUARDED'): string {
  switch (mode) {
    case 'READ':
      return 'READ · Grounding & Extraction Only (zero state mutation)';
    case 'POLICY_GATE':
      return `POLICY_GATE · Deterministic Authority (${autonomyMode} mode, 0 LLM calls)`;
    case 'WRITE':
      return `WRITE · Control-Plane Gated Execution (${autonomyMode} mode, SHA-256 / idempotency enforced)`;
  }
}

export function classifyOutcomeState(params: {
  policyDecision?: string;
  status?: string;
  ruleId?: string;
}): { state: StepOutcomeState; label: string } {
  const decision = (params.policyDecision || 'ALLOW').toUpperCase();
  const status = (params.status || 'OK').toUpperCase();
  const rule = (params.ruleId || '').toUpperCase();

  if (status === 'REJECTED_BY_OFFICER') return { state: 'BLOCKED', label: 'Dispatch declined · manual handling' };
  if (decision === 'DENY' || status === 'BLOCKED') {
    if (
      decision === 'MANUAL_ONLY' ||
      rule.includes('SENSITIVE') ||
      rule.includes('IDENTITY_HIDING') ||
      rule.includes('MANUAL')
    ) {
      return { state: 'STUCK', label: 'STUCK · MANUAL_ONLY' };
    }
    return { state: 'BLOCKED', label: 'BLOCKED · DENY' };
  }

  if (decision === 'MANUAL_ONLY') {
    return { state: 'STUCK', label: 'STUCK · MANUAL_ONLY' };
  }

  if (status === 'FAILED') return { state: 'BLOCKED', label: 'Delivery failed' };
  if (status === 'PARTIAL') return { state: 'ASK', label: 'Partial delivery' };
  if (status === 'INDEPENDENT_REVIEW_REQUIRED') return { state: 'ASK', label: 'Awaiting evidence review' };
  if (status === 'ACCEPTED') return { state: 'APPROVED', label: 'Accepted' };
  if (status === 'CLOSED_TICKET_UPDATED' || status === 'CLOSED_CITIZEN_NOTIFIED') return { state: 'APPROVED', label: 'Closed · ticket updated' };
  if (status === 'AWAITING_CITIZEN_CONFIRMATION') return { state: 'ASK', label: 'Awaiting citizen confirmation' };

  if (decision === 'ASK' || status === 'PAUSED' || status === 'PENDING_HUMAN_REVIEW') {
    return { state: 'ASK', label: 'ASK · AWAITING OFFICER' };
  }

  return { state: 'APPROVED', label: 'APPROVED · ALLOW' };
}

export function buildReasoningChain(params: {
  spans?: AgentSpan[];
  expectedPipeline?: ExpectedPipelineStage[];
  auditLogs?: AuditLog[];
  grievanceId?: string;
  categoryId?: string | null;
  policyDecision?: string;
  policyRuleId?: string;
  sensitive?: boolean;
  identityHiding?: boolean;
  autonomyMode?: string;
  policyVersion?: number;
}): ReasoningChainSummary {
  const {
    spans = [],
    expectedPipeline = [],
    auditLogs = [],
    grievanceId,
    categoryId,
    policyDecision,
    policyRuleId,
    sensitive = false,
    identityHiding = false,
    autonomyMode = 'GUARDED',
    policyVersion = 1,
  } = params;

  const steps: ReasoningStepEntry[] = [];
  const policyRefBase = `Category Master v${policyVersion} (${categoryId ?? 'UNMATCHED'}) · sensitive=${sensitive} · mask_id=${identityHiding} · mode=${autonomyMode}`;

  // Map spans + nested tool calls into chronological reasoning + command entries
  spans.forEach((span, spanIdx) => {
    const matchingStage = expectedPipeline.find(
      (st) =>
        st.agent_name.toLowerCase() === span.agent_name.toLowerCase() ||
        (span.agent_name === 'IntakeAgent' && st.stage_key === 'intake') ||
        (span.agent_name === 'RetrievalAgent' && st.stage_key === 'rag') ||
        (span.agent_name === 'PolicyAgent' && st.stage_key === 'policy') ||
        (span.agent_name === 'ControlPlaneGate' && st.stage_key === 'action')
    );

    const thoughtBase = matchingStage?.handoff_rationale || span.summary;

    if (span.tool_calls && span.tool_calls.length > 0) {
      span.tool_calls.forEach((tc, tcIdx) => {
        const { state, label } = classifyOutcomeState({
          policyDecision: tc.policy_decision,
          status: tc.status,
          ruleId: tc.rule_id,
        });
        const verb =
          state === 'BLOCKED'
            ? 'Blocked'
            : state === 'STUCK'
            ? 'Held (Manual Only)'
            : state === 'ASK'
            ? 'Paused (Ask Officer)'
            : tc.tool_mode === 'POLICY_GATE'
            ? 'Evaluated'
            : tc.tool_mode === 'WRITE'
            ? 'Executed'
            : 'Ran';

        const argPairs = Object.entries(tc.args ?? {})
          .slice(0, 4)
          .map(([k, v]) => `${k}=${typeof v === 'string' ? `"${v.slice(0, 36)}"` : JSON.stringify(v)}`)
          .join(', ');

        steps.push({
          id: `${span.span_id}-${tc.tool_call_id}-${tcIdx}`,
          thoughtProse:
            tcIdx === 0
              ? thoughtBase
              : `${span.agent_name} invoking ${tc.tool_name}() under ${tc.tool_mode} permission.`,
          commandLabel: `${verb} ${span.agent_name} · ${tc.tool_name}()`,
          agentName: span.agent_name,
          toolName: tc.tool_name,
          permissionLevel: tc.tool_mode,
          permissionDescription: describePermissionLevel(tc.tool_mode, autonomyMode),
          policyDecision: tc.policy_decision,
          outcomeState: state,
          outcomeLabel: label,
          ruleId: tc.rule_id,
          ruleExplanation: describeRuleId(tc.rule_id),
          policyReference: policyRefBase,
          latencyMs: tc.duration_ms ?? span.latency_ms,
          confidence: span.confidence,
          idempotencyKey: tc.idempotency_key,
          inputCommandPreview: `${tc.tool_name}(${argPairs})`,
          inputJson: tc.args ?? {},
          outputSummary: tc.result_summary,
          outputJson: tc.result_payload ?? { status: tc.status, summary: tc.result_summary },
          retrievedCaseIds: matchingStage?.retrieved_case_ids,
          timestamp: tc.timestamp,
        });
      });
    } else {
      const inferredMode: ToolMode =
        span.agent_name.toLowerCase().includes('policy') ||
        span.agent_name.toLowerCase().includes('gate')
          ? 'POLICY_GATE'
          : span.agent_name.toLowerCase().includes('dispatch')
          ? 'WRITE'
          : 'READ';
      const spanRule =
        (typeof span.metadata?.rule_id === 'string' ? span.metadata.rule_id : undefined) ||
        matchingStage?.policy_rule_id ||
        (inferredMode === 'POLICY_GATE' ? policyRuleId || 'RULE_POLICY_EVALUATION' : 'RULE_READ_ONLY_GROUNDING');
      const spanDecision: PolicyDecision =
        span.status === 'BLOCKED'
          ? sensitive
            ? 'MANUAL_ONLY'
            : 'DENY'
          : span.status === 'PAUSED'
          ? 'ASK'
          : 'ALLOW';
      const { state, label } = classifyOutcomeState({
        policyDecision: spanDecision,
        status: span.status,
        ruleId: spanRule,
      });

      steps.push({
        id: `${span.span_id}-${spanIdx}`,
        thoughtProse: thoughtBase,
        commandLabel: `Ran ${span.agent_name}`,
        agentName: span.agent_name,
        toolName: span.agent_name,
        permissionLevel: inferredMode,
        permissionDescription: describePermissionLevel(inferredMode, autonomyMode),
        policyDecision: spanDecision,
        outcomeState: state,
        outcomeLabel: label,
        ruleId: spanRule,
        ruleExplanation: describeRuleId(spanRule),
        policyReference: policyRefBase,
        latencyMs: span.latency_ms,
        confidence: span.confidence,
        inputCommandPreview: `${span.agent_name}.run({ grievance_id: "${grievanceId ?? 'N/A'}" })`,
        inputJson: matchingStage?.inputs_preview ?? { grievance_id: grievanceId ?? null },
        outputSummary: span.summary,
        outputJson:
          (span.metadata as Record<string, unknown> | undefined) ??
          matchingStage?.outputs_preview ?? { status: span.status },
        retrievedCaseIds: matchingStage?.retrieved_case_ids,
      });
    }
  });

  // Append post-pipeline lifecycle events from immutable audit_logs (officer approvals, rejections, citizen disputes)
  const lifecycleLogs = caseLogsInOrder(auditLogs, grievanceId).filter(l => l.operation !== 'process_grievance');

  for (const log of lifecycleLogs) {
    const { state, label } = classifyOutcomeState({
      policyDecision: log.policy_decision,
      status: log.result,
      ruleId: log.rule_id,
    });
    const mode = ledgerMode(log.operation);

    steps.push({
      id: `audit-${log.log_id}`,
      thoughtProse: log.reasoning_summary,
      commandLabel: `${log.actor} · ${log.operation}()`,
      agentName: log.agent_name || log.actor,
      toolName: log.operation,
      permissionLevel: mode,
      permissionDescription: describePermissionLevel(mode, autonomyMode),
      policyDecision: log.policy_decision,
      outcomeState: state,
      outcomeLabel: label,
      ruleId: log.rule_id,
      ruleExplanation: describeRuleId(log.rule_id),
      policyReference: `Immutable Ledger ${log.log_id} · actor=${log.actor} · policy_v${log.policy_version}`,
      latencyMs: 1,
      confidence: log.confidence,
      inputCommandPreview: `${log.operation}({ actor: "${log.actor}", grievance_id: "${log.grievance_id}" })`,
      inputJson: { actor: log.actor, model: log.model, operation: log.operation },
      outputSummary: `${log.result} — ${log.reasoning_summary}`,
      outputJson: (log.span_json as Record<string, unknown>) ?? { result: log.result },
      timestamp: log.timestamp,
    });
  }

  let approvedCount = 0;
  let askCount = 0;
  let stuckCount = 0;
  let blockedCount = 0;

  for (const s of steps) {
    if (s.outcomeState === 'APPROVED') approvedCount += 1;
    else if (s.outcomeState === 'ASK') askCount += 1;
    else if (s.outcomeState === 'STUCK') stuckCount += 1;
    else blockedCount += 1;
  }

  const overall = classifyOutcomeState({
    policyDecision:
      policyDecision ??
      (stuckCount > 0
        ? 'MANUAL_ONLY'
        : blockedCount > 0
        ? 'DENY'
        : askCount > 0
        ? 'ASK'
        : 'ALLOW'),
    ruleId: policyRuleId,
  });

  // Individual entries preserve the intake decision. The headline follows the
  // committed workflow even if the original policy paused automated dispatch.
  const decision = expectedPipeline.find(s => s.stage_key === 'decision')?.outputs_preview;
  const step = decision?.workflow_step;
  if (typeof step === 'string' && Object.hasOwn(progressLabels, step)) {
    const reopened = decision?.final_status === 'REOPENED_DISPUTE';
    overall.label = `${reopened ? 'Reopened · ' : ''}${progressLabels[step as ProgressStep]}`;
    overall.state = reopened || ['assignment', 'review', 'confirmation'].includes(step) ? 'ASK' : 'APPROVED';
  }

  return {
    totalSteps: steps.length,
    approvedCount,
    askCount,
    stuckCount,
    blockedCount,
    overallState: overall.state,
    overallLabel: overall.label,
    steps,
  };
}
