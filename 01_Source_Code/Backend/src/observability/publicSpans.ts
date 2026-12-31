import type { AgentSpan, Grievance, ToolCallTrace } from '../../../Other_Files/shared/types.ts';
import { protectedCase } from '../workflow/privacy.ts';

const agents = [
  'IntakeAgent', 'RetrievalAgent', 'IncidentAgent', 'DeciderSafetyGate',
  'PolicyAgent', 'PriorityAndSLAAgent', 'ControlPlaneGate',
];

// An uppercase name or place can look like a rule code. Only publish pipeline rules.
const rules = new Set([
  'RULE_READ_CATEGORY_MASTER', 'RULE_RAG_ADVISORY_ONLY', 'RULE_ZERO_SILENT_MERGE', 'RULE_PRIORITY_FLOOR_PRESERVED',
  'RULE_DECIDER_PASS', 'RULE_DECIDER_CATEGORY_MISMATCH', 'RULE_DECIDER_DANGER_FLAGGED', 'RULE_DECIDER_PROTECTED_FLAGGED',
  'RULE_DECIDER_DANGER_OR_PROTECTED', 'RULE_DECIDER_ERROR_HUMAN_REVIEW', 'RULE_DECIDER_ESCALATED_HUMAN_REVIEW',
  'RULE_DECIDER_TIMEOUT_HUMAN_REVIEW', 'RULE_DECIDER_UNAVAILABLE_HUMAN_REVIEW', 'RULE_DECIDER_UNSURE_OR_BLOCKED',
  'RULE_HAZARD_TRIPWIRE_NONE', 'RULE_HAZARD_TRIPWIRE_PRIVACY', 'RULE_HAZARD_TRIPWIRE_WOMEN_CHILD_SAFETY',
  'RULE_HAZARD_TRIPWIRE_ELECTRICAL', 'RULE_HAZARD_TRIPWIRE_VIOLENCE_THREAT', 'RULE_HAZARD_TRIPWIRE_FIRE_GAS',
  'RULE_HAZARD_TRIPWIRE_COLLAPSE_MANHOLE', 'RULE_HAZARD_TRIPWIRE_MEDICAL_CONFIDENTIAL', 'RULE_HAZARD_TRIPWIRE_HUMAN_REVIEW',
  'RULE_ASK_ALWAYS_MODE', 'RULE_READ_ONLY_MODE', 'RULE_LOW_RISK_MODE_HIGH_PRIORITY_GATE', 'RULE_HUMAN_APPROVAL_REQUIRED',
  'RULE_DUPLICATE_REVIEW_GATE', 'RULE_FALLBACK_INTAKE_HUMAN_REVIEW', 'RULE_MISSING_DEPARTMENT', 'RULE_REQUIRED_DETAILS',
  'RULE_MISSING_LOCATION_HUMAN_REVIEW', 'RULE_UNKNOWN_OR_LOW_CONFIDENCE', 'RULE_ROUTINE_AUTO_RESOLVE',
  'RULE_PROMPT_INJECTION_BLOCKED', 'RULE_SENSITIVE_HUMAN_GATE', 'RULE_PROTECTED_MANUAL_REVIEW',
  'RULE_HUMAN_AUTHORIZED', 'RULE_IDENTITY_PROTECTION', 'RULE_SENSITIVE_NO_AUTO_CLOSE', 'RULE_PROACTIVE_SLA_ESCALATION',
  'RULE_NO_AI_REJECT', 'RULE_NO_AI_LIABILITY', 'RULE_AUDIT_IMMUTABLE',
]);

function oneOf<const T extends string>(value: unknown, ...allowed: T[]) {
  return allowed.find(item => item === value);
}

function matching(value: unknown, pattern: RegExp) {
  return typeof value === 'string' && pattern.test(value) ? value : undefined;
}

export const publicCategoryId = (v: unknown) => v === null ? null : matching(v, /^(?:C\d{3}|UNMATCHED)$/);
const category = publicCategoryId;
const department = (v: unknown) => matching(v, /^D\d{3}$/);
const grievance = (v: unknown) => matching(v, /^GRV-(?:\d{4}-)?\d{1,9}$/);
export const publicEvidenceIds = (ids: unknown[]) => ids.slice(0, 5).map(grievance).filter(id => id !== undefined);
const rule = (v: unknown) => typeof v === 'string' && rules.has(v) ? v : undefined;
const engine = (v: unknown) => oneOf(v, 'gemini-embedding-2', 'tfidf-fallback');
const flag = (v: unknown) => typeof v === 'boolean' ? v : undefined;
const number = (v: unknown, max = 999_999_999, min = 0) =>
  typeof v === 'number' && v >= min && v <= max ? v : undefined;
const count = (v: unknown) => Number.isSafeInteger(v) ? number(v) : undefined;
const probability = (v: unknown) => number(v, 1);
const hours = (v: unknown) => v === null ? null : number(v);

function timestamp(value: unknown) {
  const iso = matching(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/);
  return iso && Number.isFinite(Date.parse(iso)) ? iso : undefined;
}

// Only pass explicitly projected primitives (and the bounded historical ID list).
// Omit invalid/missing values but retain false, zero and recorded nulls.
function fields(values: Record<string, string | number | boolean | string[] | null | undefined>) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

function publicCall(call: ToolCallTrace, metadata: Record<string, unknown>, index: number): ToolCallTrace | undefined {
  const tool_mode = oneOf(call.tool_mode, 'READ', 'WRITE', 'POLICY_GATE');
  const policy_decision = oneOf(call.policy_decision, 'ALLOW', 'ASK', 'DENY', 'MANUAL_ONLY');
  const status = oneOf(call.status, 'OK', 'PAUSED', 'BLOCKED');
  if (!tool_mode || !policy_decision || !status) return;

  const rule_id = rule(call.rule_id) ?? 'RULE_UNKNOWN';
  const a = call.args ?? {};
  const r = call.result_payload ?? {};
  let tool_name = call.tool_name;
  let args: Record<string, unknown> = {};
  let result: Record<string, unknown> = {};
  let summary = `${status} · ${rule_id}`;

  switch (tool_name) {
    case 'get_category_rules': {
      args = fields({ category_id: category(a.category_id) });
      result = fields({
        matched: flag(r.matched), category_id: category(r.category_id), department_id: department(r.department_id),
        sensitive: flag(r.sensitive), identity_hiding: flag(r.identity_hiding),
        sla_days: count(r.sla_days), policy_version: count(r.policy_version),
      });
      if (result.matched === false) summary = 'No matching category';
      else if (result.category_id) summary = `Category ${result.category_id}` +
        (result.department_id ? ` · Department ${result.department_id}` : '');
      break;
    }
    case 'search_historical_cases': {
      args = fields({ category_id: category(a.category_id), retrieval_engine: engine(a.retrieval_engine), top_k: count(a.top_k) });
      const rawIds = r.retrieved_ids ?? metadata.retrieved_ids;
      const ids = Array.isArray(rawIds) ? publicEvidenceIds(rawIds) : undefined;
      const similarity = ids?.length ? number(metadata.top_similarity, 1, -1) : undefined;
      result = fields({
        retrieval_engine: engine(r.retrieval_engine ?? metadata.retrieval_engine),
        dense_dimension: count(r.dense_dimension ?? metadata.dense_dimension),
        corpus_size: count(metadata.corpus_size), pool_size: count(metadata.pool_size),
        retrieved_ids: ids, top_similarity: similarity, advisory_only: flag(r.advisory_only),
        p75_resolution_hours: hours(r.p75_resolution_hours), p75_sample_count: count(r.p75_sample_count ?? metadata.p75_sample_count),
      });
      if (ids) summary = `Historical references: ${ids.length}` +
        (similarity !== undefined ? ` · Top similarity: ${similarity}` : '');
      break;
    }
    case 'detect_duplicate_incidents': {
      args = fields({ category_id: category(a.category_id) });
      const id = r.incident_id === null ? null : matching(r.incident_id, /^INC-\d{1,9}$/);
      result = fields({
        incident_id: id, distinct_citizens: count(r.distinct_citizens),
        has_open_duplicate_review: flag(r.has_open_duplicate_review),
      });
      if (id === null) summary = 'No incident link recorded';
      else if (id) summary = `Proposed incident link: ${id}`;
      break;
    }
    case 'evaluate_decider_and_tripwire': {
      const thresholds = a.thresholds as Record<string, unknown> | undefined;
      const probabilities = r.probabilities as Record<string, unknown> | undefined;
      args = fields({
        proposed_category_id: category(a.proposed_category_id),
        danger_escalate_at: probability(thresholds?.danger_escalate_at),
        protected_escalate_at: probability(thresholds?.protected_escalate_at),
        category_fits_min: probability(thresholds?.category_fits_min),
      });
      result = fields({
        status: oneOf(r.status, 'OK', 'TIMEOUT', 'ERROR', 'MISSING_KEY', 'UNSURE_BLOCKED'),
        danger: probability(probabilities?.danger), protected: probability(probabilities?.protected),
        category_fits: probability(probabilities?.category_fits), tripwire_triggered: flag(metadata.tripwire_triggered),
        rule_fired: rule(r.rule_fired),
      });
      summary = `Safety check: ${policy_decision} · ${rule_id}`;
      break;
    }
    case 'evaluate_policy_gate': {
      args = fields({
        operation: oneOf(a.operation, 'create_work_order'), actor: oneOf(a.actor, 'AI_SYSTEM', 'HUMAN_OFFICER'),
        category_id: category(a.category_id), confidence: probability(a.confidence),
        autonomy_mode: oneOf(a.autonomy_mode, 'GUARDED', 'ASK_ALWAYS', 'LOW_RISK', 'READ_ONLY'),
        hazard_tripwire: flag(a.hazard_tripwire), used_fallback: flag(a.used_fallback),
        decider_escalated: flag(a.decider_escalated), location_missing: flag(a.location_missing),
        untrusted_directive: flag(a.untrusted_directive),
      });
      result = fields({ decision: policy_decision, rule_id, policy_version: count(r.policy_version) });
      summary = `Work-order policy: ${policy_decision} · ${rule_id}`;
      break;
    }
    case 'compute_priority_and_sla': {
      args = fields({
        urgency: matching(a.urgency, /^(routine|low|medium|high|immediate|critical)$/i),
        distinct_citizens: count(a.distinct_citizens), sla_days: count(a.sla_days),
      });
      result = fields({
        band: oneOf(r.band, 'P1', 'P2', 'P3', 'P4'), total_score: number(r.total_score, 100),
        due_at: timestamp(r.due_at), p75_hours: hours(r.p75_hours), p75_sample_count: count(r.p75_sample_count),
      });
      if (result.band) summary = `Priority ${result.band}` + (args.sla_days !== undefined ? ` · SLA: ${args.sla_days}d` : '');
      break;
    }
    case 'create_work_order': {
      args = fields({ grievance_id: grievance(a.grievance_id), department_id: department(a.department_id) });
      result = fields({
        final_status: oneOf(metadata.final_status, 'WORK_ORDER_DISPATCHED'), ai_auto_closed: flag(metadata.ai_auto_closed),
      });
      if (status === 'OK' && result.final_status) summary = 'Work order issued';
      break;
    }
    case 'request_human_review': {
      args = fields({
        grievance_id: grievance(a.grievance_id), proposed_action: oneOf(a.proposed_action, 'assign_department_and_dispatch'),
        identity_hiding: flag(a.identity_hiding),
      });
      result = fields({ status: oneOf(r.status, 'PENDING_HUMAN_REVIEW') });
      if (result.status) summary = 'Held for officer review';
      break;
    }
    case 'send_notification':
    case 'close_as_resolved':
    case 'create_escalation':
      break; // Registered tools without a public payload schema.
    default:
      tool_name = 'unknown_tool';
  }

  return {
    tool_call_id: matching(call.tool_call_id, /^(?:TC|TOOL)-[a-fA-F0-9]{1,6}$/) ?? `TC-${index + 1}`,
    tool_name, tool_mode, args, policy_decision, rule_id, status, duration_ms: number(call.duration_ms) ?? 0,
    result_summary: summary, ...(Object.keys(result).length ? { result_payload: result } : {}),
    timestamp: timestamp(call.timestamp) ?? '',
  };
}

/** Rebuild the public trace from recorded facts. Even internal summaries may contain reporter details. */
export function publicSpans(g: Grievance): AgentSpan[] {
  if (protectedCase(g)) return [];
  return (g.spans ?? []).flatMap((span, index) => {
    const status = oneOf(span.status, 'OK', 'PAUSED', 'BLOCKED', 'ALERT');
    if (!status) return [];
    const agent_name = oneOf(span.agent_name, ...agents) ?? 'UnknownAgent';
    const tool_calls = (span.tool_calls ?? []).map((call, i) => publicCall(call, span.metadata ?? {}, i))
      .filter(call => call !== undefined);
    return [{
      span_id: matching(span.span_id, /^(?:SPN?-[a-fA-F0-9]{1,6}|S\d{1,6})$/) ?? `SPN-${index + 1}`,
      agent_name, status, latency_ms: number(span.latency_ms) ?? 0, confidence: probability(span.confidence),
      summary: tool_calls.map(call => call.result_summary).join(' · ') || `${agent_name} · ${status}`,
      tool_calls,
    }];
  });
}
