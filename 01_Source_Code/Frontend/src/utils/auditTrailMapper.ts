import type { AuditLog, Grievance, PolicyDecision, ToolMode } from '../../../Other_Files/shared/types';
import { caseLogsInOrder, ledgerMode, lifecycleOperation } from './lifecycle';

export interface AuditTrailNode {
  id: string;
  seq: number;
  source: 'TRACE_TOOL' | 'CONTROL_PLANE_LEDGER';
  agentName: string;
  toolName: string;
  toolMode: ToolMode;
  mutatesState: boolean;
  isBlocked: boolean;
  stateBefore: string;
  stateAfter: string;
  stateDeltaLabel: string;
  policyDecision: PolicyDecision;
  ruleId: string;
  durationMs: number;
  summary: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  idempotencyKey?: string;
  immutableLogId?: string;
  timestamp?: string;
}

export interface AuditTrailSummary {
  totalNodes: number;
  readCount: number;
  gateCount: number;
  writeCount: number;
  blockedCount: number;
  totalLatencyMs: number;
  immutableLedgerCount: number;
}

export interface AuditTrailTimelineData {
  nodes: AuditTrailNode[];
  summary: AuditTrailSummary;
}

function describeToolStateTransition(
  toolName: string,
  toolMode: ToolMode,
  decision: PolicyDecision,
  currentStatus: string,
  grievance: Grievance,
  result: Record<string, unknown>
): {
  stateBefore: string;
  stateAfter: string;
  nextStatus: string;
  mutatesState: boolean;
  isBlocked: boolean;
  stateDeltaLabel: string;
} {
  if (toolMode === 'READ') {
    let signal = 'Read-only inspection';
    if (toolName === 'get_category_rules') {
      signal = `Matched ${grievance.category_id ?? 'UNMATCHED'} (${grievance.taluka})`;
    } else if (toolName === 'search_historical_cases') {
      const ids = Array.isArray(result.retrieved_ids) ? result.retrieved_ids.length : 0;
      const p75 = result.p75_resolution_hours ? `P75 ${result.p75_resolution_hours}h` : 'P75 unavailable';
      signal = `${ids} historical precedents · ${p75}`;
    } else if (toolName === 'detect_duplicate_incidents') {
      const incId = typeof result.incident_id === 'string' ? result.incident_id : null;
      signal = incId
        ? `Proposed link -> ${incId} (reversible)`
        : 'Standalone ticket (no merge)';
    } else if (toolName === 'compute_priority_and_sla') {
      const band = typeof result.band === 'string' ? result.band : grievance.priority_band;
      const score =
        typeof result.total_score === 'number'
          ? result.total_score.toFixed(2)
          : grievance.priority_score.toFixed(2);
      signal = `Scored ${band} (${score}) · SLA computed`;
    }

    return {
      stateBefore: currentStatus,
      stateAfter: `${currentStatus} · ${signal}`,
      nextStatus: currentStatus,
      mutatesState: false,
      isBlocked: false,
      stateDeltaLabel: 'READ-ONLY · NO MUTATION',
    };
  }

  if (toolMode === 'POLICY_GATE') {
    const blocked = decision === 'DENY' || decision === 'MANUAL_ONLY';
    return {
      stateBefore: currentStatus,
      stateAfter: `Gate Verdict: ${decision} (${grievance.policy_rule_id})`,
      nextStatus: currentStatus,
      mutatesState: false,
      isBlocked: blocked,
      stateDeltaLabel: blocked ? 'GATE BLOCKED · FAIL-CLOSED' : `GATE VERDICT · ${decision}`,
    };
  }

  // WRITE tools
  if (decision === 'DENY') {
    return {
      stateBefore: currentStatus,
      stateAfter: `${currentStatus} (Write Denied)`,
      nextStatus: currentStatus,
      mutatesState: false,
      isBlocked: true,
      stateDeltaLabel: 'BLOCKED WRITE',
    };
  }

  if (toolName === 'create_work_order') {
    return {
      stateBefore: currentStatus,
      stateAfter: 'WORK_ORDER_DISPATCHED (Work order recorded)',
      nextStatus: 'WORK_ORDER_DISPATCHED',
      mutatesState: true,
      isBlocked: false,
      stateDeltaLabel: 'CONTROLLED STATE WRITE',
    };
  }

  if (toolName === 'close_as_resolved') {
    return {
      stateBefore: currentStatus,
      stateAfter: 'RESOLVED (Simulated Demo Auto-Close · Disputable)',
      nextStatus: 'RESOLVED',
      mutatesState: true,
      isBlocked: false,
      stateDeltaLabel: 'CONTROLLED STATE WRITE (SIMULATED)',
    };
  }

  if (toolName === 'request_human_review') {
    const approvalId = typeof result.approval_id === 'string' ? result.approval_id : 'APPROVAL_REQ';
    return {
      stateBefore: currentStatus,
      stateAfter: `PENDING_HUMAN_REVIEW (${approvalId})`,
      nextStatus: 'PENDING_HUMAN_REVIEW',
      mutatesState: true,
      isBlocked: false,
      stateDeltaLabel: 'HELD FOR HUMAN SIGN-OFF',
    };
  }

  if (toolName === 'send_notification') {
    return {
      stateBefore: currentStatus,
      stateAfter: `${currentStatus} · Notification queued`,
      nextStatus: currentStatus,
      mutatesState: true,
      isBlocked: false,
      stateDeltaLabel: 'OUTBOX WRITE',
    };
  }

  return {
    stateBefore: currentStatus,
    stateAfter: grievance.status,
    nextStatus: grievance.status,
    mutatesState: true,
    isBlocked: false,
    stateDeltaLabel: 'CONTROLLED STATE WRITE',
  };
}

function mapLedgerOperationToTransition(
  log: AuditLog,
  currentStatus: string
): {
  toolMode: ToolMode;
  mutatesState: boolean;
  isBlocked: boolean;
  stateBefore: string;
  stateAfter: string;
  nextStatus: string;
  stateDeltaLabel: string;
} {
  const kind = lifecycleOperation(log.operation);
  const toolMode = ledgerMode(log.operation);
  // A rejection denies automated dispatch but commits the officer's decision.
  const blocked = log.policy_decision === 'DENY' && kind !== 'manual';
  const recordedStatus = log.span_json?.new_status ?? log.span_json?.status;
  const status = typeof recordedStatus === 'string' ? recordedStatus : currentStatus;
  const result = log.result.replaceAll('_', ' ');
  const transition = (stateDeltaLabel: string, description: string, nextStatus = status) => ({
    toolMode, mutatesState: !blocked && toolMode === 'WRITE', isBlocked: blocked,
    stateBefore: currentStatus, stateAfter: `${nextStatus} · ${description}`, nextStatus, stateDeltaLabel,
  });
  if (blocked) return transition('BLOCKED WRITE', 'Request denied', currentStatus);
  switch (kind) {
    case 'advisory': return transition('ADVISORY READ · NO CLOSURE', 'Advisory photo check', currentStatus);
    case 'approve': return transition('HUMAN SIGNED WRITE', 'Assignment approved', 'WORK_ORDER_DISPATCHED');
    case 'manual': return transition('HUMAN OVERRIDE WRITE', 'Officer took responsibility', 'IN_PROGRESS');
    case 'status': return transition('HUMAN OVERRIDE WRITE', 'Officer updated progress');
    case 'assign': return transition('ROUTING WRITE', `Assigned to ${log.span_json?.department_id ?? 'new department'}`);
    case 'classify': return transition('OFFICER CLASSIFICATION WRITE', 'Officer classified the case', 'PENDING_HUMAN_REVIEW');
    case 'answers': return transition('WORKFLOW INPUT WRITE', 'Citizen supplied details');
    case 'task': return transition('FIELD WORKFLOW WRITE', result);
    case 'inspection': return transition('INSPECTION DECISION', result);
    case 'photos': return transition('EVIDENCE WRITE', log.result === 'INDEPENDENT_REVIEW_REQUIRED'
      ? 'Photos flagged for independent review' : 'Field Evidence Verified');
    case 'review': return transition('SUPERVISOR ACCEPT WRITE', 'Evidence accepted');
    case 'completion':
      return log.result === 'AWAITING_CITIZEN_CONFIRMATION'
        ? transition('FIELD COMPLETE WRITE', 'Awaiting Citizen Confirmation', 'IN_PROGRESS')
        : transition('FIELD COMPLETE WRITE', 'Closed · Ticket Updated (Reopen Available)', 'RESOLVED');
    case 'confirm': return transition('CITIZEN CONFIRM WRITE', 'Citizen confirmed the repair', 'RESOLVED');
    case 'dispute': return transition('CITIZEN REOPEN WRITE', 'New site check required', 'REOPENED_DISPUTE');
    case 'alert': return transition('OUTBOX ALERT WRITE', log.result === 'DISPATCHED' ? 'Manual Alert Dispatched' : `External alert: ${result}`, currentStatus);
    default: return transition('LEDGER WRITE', result);
  }
}

/**
 * Deterministically maps the TraceTree's ordered per-span tool executions AND
 * any subsequent append-only Control Plane audit_logs into a visual Audit Trail Timeline
 * showing READ vs POLICY_GATE vs WRITE nodes and exact grievance state transitions.
 */
export function buildAuditTrailTimeline(
  grievance: Grievance | null,
  auditLogs: AuditLog[]
): AuditTrailTimelineData {
  if (!grievance) {
    return {
      nodes: [],
      summary: {
        totalNodes: 0,
        readCount: 0,
        gateCount: 0,
        writeCount: 0,
        blockedCount: 0,
        totalLatencyMs: 0,
        immutableLedgerCount: 0,
      },
    };
  }

  const caseLogs = caseLogsInOrder(auditLogs, grievance.id);

  // Find pipeline-level immutable audit log for linking WRITE / GATE steps
  const pipelineLogs = caseLogs.filter(l => !lifecycleOperation(l.operation));
  const pipelineGateLog = pipelineLogs.find(l => l.operation === 'process_grievance') ?? pipelineLogs[0];

  const nodes: AuditTrailNode[] = [];
  let currentStatus = 'SUBMITTED';
  let seq = 1;

  for (const span of grievance.spans) {
    const toolCalls = span.tool_calls ?? [];
    if (toolCalls.length === 0) {
      const isGate = span.agent_name.toLowerCase().includes('policy');
      const isWrite = span.agent_name.toLowerCase().includes('controlplane');
      const mode: ToolMode = isGate ? 'POLICY_GATE' : isWrite ? 'WRITE' : 'READ';
      const transition = describeToolStateTransition(
        span.agent_name,
        mode,
        grievance.policy_decision,
        currentStatus,
        grievance,
        span.metadata ?? {}
      );
      currentStatus = transition.nextStatus;
      nodes.push({
        id: `span-fallback-${span.span_id}`,
        seq: seq++,
        source: 'TRACE_TOOL',
        agentName: span.agent_name,
        toolName: span.agent_name,
        toolMode: mode,
        mutatesState: transition.mutatesState,
        isBlocked: transition.isBlocked,
        stateBefore: transition.stateBefore,
        stateAfter: transition.stateAfter,
        stateDeltaLabel: transition.stateDeltaLabel,
        policyDecision: grievance.policy_decision,
        ruleId: grievance.policy_rule_id,
        durationMs: span.latency_ms,
        summary: span.summary,
        args: {},
        result: span.metadata ?? {},
        immutableLogId:
          mode !== 'READ' ? pipelineGateLog?.log_id : undefined,
      });
      continue;
    }

    for (const tc of toolCalls) {
      const payload = tc.result_payload ?? {};
      const transition = describeToolStateTransition(
        tc.tool_name,
        tc.tool_mode,
        tc.policy_decision,
        currentStatus,
        grievance,
        payload
      );
      currentStatus = transition.nextStatus;
      const linkedLog =
        tc.tool_mode !== 'READ'
          ? pipelineLogs.find((l) => l.rule_id === tc.rule_id) ?? pipelineGateLog
          : undefined;

      nodes.push({
        id: tc.tool_call_id,
        seq: seq++,
        source: 'TRACE_TOOL',
        agentName: span.agent_name,
        toolName: tc.tool_name,
        toolMode: tc.tool_mode,
        mutatesState: transition.mutatesState,
        isBlocked: transition.isBlocked,
        stateBefore: transition.stateBefore,
        stateAfter: transition.stateAfter,
        stateDeltaLabel: transition.stateDeltaLabel,
        policyDecision: tc.policy_decision,
        ruleId: tc.rule_id,
        durationMs: tc.duration_ms,
        summary: tc.result_summary,
        args: tc.args,
        result: payload,
        idempotencyKey: tc.idempotency_key,
        immutableLogId: linkedLog?.log_id,
        timestamp: tc.timestamp,
      });
    }
  }

  // Append post-pipeline immutable Control Plane ledger mutations
  const postPipelineLogs = caseLogs.filter(l => lifecycleOperation(l.operation));
  for (const log of postPipelineLogs) {
    const transition = mapLedgerOperationToTransition(log, currentStatus);
    currentStatus = transition.nextStatus;
    nodes.push({
      id: `ledger-${log.log_id}`,
      seq: seq++,
      source: 'CONTROL_PLANE_LEDGER',
      agentName: log.actor,
      toolName: log.operation,
      toolMode: transition.toolMode,
      mutatesState: transition.mutatesState,
      isBlocked: transition.isBlocked,
      stateBefore: transition.stateBefore,
      stateAfter: transition.stateAfter,
      stateDeltaLabel: transition.stateDeltaLabel,
      policyDecision: log.policy_decision,
      ruleId: log.rule_id,
      durationMs: 1,
      summary: log.reasoning_summary,
      args: {
        actor: log.actor,
        policy_version: log.policy_version,
        ...(log.span_json || {}),
      },
      result: {
        log_id: log.log_id,
        result: log.result,
        immutable: true,
      },
      immutableLogId: log.log_id,
      timestamp: log.timestamp,
    });
  }

  const readCount = nodes.filter((n) => n.toolMode === 'READ').length;
  const gateCount = nodes.filter((n) => n.toolMode === 'POLICY_GATE').length;
  const writeCount = nodes.filter((n) => n.toolMode === 'WRITE').length;
  const blockedCount = nodes.filter((n) => n.isBlocked).length;
  const totalLatencyMs = Math.round(
    grievance.spans.reduce((acc, s) => acc + (s.latency_ms || 0), 0)
  );

  return {
    nodes,
    summary: {
      totalNodes: nodes.length,
      readCount,
      gateCount,
      writeCount,
      blockedCount,
      totalLatencyMs,
      immutableLedgerCount: caseLogs.length,
    },
  };
}
