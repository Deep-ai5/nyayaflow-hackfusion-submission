import crypto from 'node:crypto';
import type { PolicyDecision, ToolCallTrace } from '../../../Other_Files/shared/types.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';

export interface RegisteredToolSpec {
  name: string;
  mode: 'READ' | 'WRITE' | 'POLICY_GATE';
  permission_model: string;
  description: string;
  input_schema: Record<string, string>;
}

/**
 * Hermes-inspired Typed Tool Registry for NyayaFlow (PRD v2 FR-06).
 * Every agent tool call passes through this registry with structured schema metadata,
 * PII-redacted argument logging, idempotency keys, and mandatory Control Plane policy verdicts.
 * Unlike unconstrained CLI agents, shell/filesystem execution is strictly absent.
 */
export const NYAYAFLOW_TOOL_REGISTRY: RegisteredToolSpec[] = [
  {
    name: 'get_category_rules',
    mode: 'READ',
    permission_model: 'ALLOW (read-only lookup from runtime Category Master)',
    description: 'Reads sensitive, identity_hiding, auto_resolution_allowed, sla_days, and department mapping dynamically.',
    input_schema: { category_id: 'string | null' },
  },
  {
    name: 'search_historical_cases',
    mode: 'READ',
    permission_model: 'ALLOW (advisory RAG only — cannot override policy)',
    description: 'Retrieves top-k similar Nanded district historical cases via normalized English query cosine similarity.',
    input_schema: { normalized_english_query: 'string', category_id: 'string | null', top_k: 'number' },
  },
  {
    name: 'detect_duplicate_incidents',
    mode: 'READ',
    permission_model: 'ALLOW (reversible AI_PROPOSED link — zero silent merge)',
    description: 'Evaluates 0.55*semantic + 0.30*geo + 0.15*temporal composite similarity against active tickets.',
    input_schema: { category_id: 'string', taluka: 'string', locality: 'string' },
  },
  {
    name: 'evaluate_policy_gate',
    mode: 'POLICY_GATE',
    permission_model: 'DETERMINISTIC FAIL-CLOSED (DENY > MANUAL_ONLY > ASK > ALLOW)',
    description: 'Zero-LLM deterministic authorization gate enforcing Category Master & hard invariants.',
    input_schema: { operation: 'string', actor: 'AI_SYSTEM | HUMAN_OFFICER', category_id: 'string | null', confidence: 'number' },
  },
  {
    name: 'compute_priority_and_sla',
    mode: 'READ',
    permission_model: 'ALLOW (advisory score; cannot lower below master priority floor)',
    description: 'Computes 0.5*Severity + 0.3*Urgency + 0.2*LogCappedPopulation and due_at + P75 SLA risk.',
    input_schema: { urgency: 'string', distinct_citizens: 'number', sla_days: 'number' },
  },
  {
    name: 'create_work_order',
    mode: 'WRITE',
    permission_model: 'CONDITIONAL ALLOW (routine) / ASK (sensitive or uncertain)',
    description: 'Records one work order per assignment. Eligible orders notify configured operators and the enabled HTTPS webhook.',
    input_schema: { grievance_id: 'string' },
  },
  {
    name: 'send_notification',
    mode: 'WRITE',
    permission_model: 'ALLOW for eligible cases and configured destinations; blocked in READ_ONLY',
    description: 'Queues a redacted status update for one operator channel. CITIZEN_NOTICE targets the originating Telegram chat.',
    input_schema: { grievance_id: 'string', channel: 'TELEGRAM | EMAIL | WHATSAPP | CITIZEN_NOTICE' },
  },
  {
    name: 'close_as_resolved',
    mode: 'WRITE',
    permission_model: 'DENY direct closure; field verification required',
    description: 'Directs officers to submit verified field completion. Citizens can reopen the same ticket.',
    input_schema: { grievance_id: 'string', confidence: 'number' },
  },
  {
    name: 'create_escalation',
    mode: 'WRITE',
    permission_model: 'ALLOW (proactive SLA risk escalation to configured operators; blocked in READ_ONLY)',
    description: 'Emits an idempotent proactive SLA risk or breach escalation alert to the responsible department supervisor outbox.',
    input_schema: { grievance_id: 'string', reason: 'string' },
  },
  {
    name: 'request_human_review',
    mode: 'WRITE',
    permission_model: 'ALWAYS ALLOW (fail-closed human approval gate with SHA-256 payload binding)',
    description: 'Creates a single-use SHA-256 bound ApprovalRequest in PENDING_HUMAN_REVIEW.',
    input_schema: { grievance_id: 'string', rule_id: 'string', payload_hash: 'string' },
  },
];

export interface ProceduralSkillPlaybook {
  skill_id: string;
  title: string;
  trigger: string;
  advisory_steps: string[];
  governance_guard: string;
}

/**
 * Hermes-inspired Procedural Skill Playbooks (Advisory Only — Governed by Control Plane).
 * Captures repeatable civic redressal procedures derived from historical Nanded resolutions.
 */
export const PROCEDURAL_SKILLS: ProceduralSkillPlaybook[] = [
  {
    skill_id: 'skill:routine-civic-fasttrack',
    title: 'Routine Civic Fast-Track Verification',
    trigger: 'sensitive=false AND identity_hiding=false AND auto_resolution_allowed=true AND confidence >= 0.85',
    advisory_steps: [
      'Normalize Marathi/Hindi complaint into English RAG query & retrieve top-3 historical precedents.',
      'Record the work order and check delivery receipts for the configured destinations.',
      'Verify field completion before closure and keep the ticket available for disputes.',
    ],
    governance_guard: 'Blocked immediately if officer flips category to sensitive=true or citizen disputes.',
  },
  {
    skill_id: 'skill:whistleblower-shield-gate',
    title: 'Whistleblower Identity-Masking & SHA-256 Officer Gate',
    trigger: 'sensitive=true OR identity_hiding=true',
    advisory_steps: [
      'Strip name, phone, email, and Aadhaar patterns from all downstream webhook and trace payloads.',
      'Generate bilingual Officer Copilot action plan from historical precedent without mutating status.',
      'Seal proposed dispatch payload in SHA-256 single-use ApprovalRequest for authorized human sign-off.',
    ],
    governance_guard: 'Hard invariant RULE_SENSITIVE_NO_AUTO_CLOSE forbids AI closure regardless of prompt text.',
  },
  {
    skill_id: 'skill:zero-silent-merge-cluster',
    title: 'Multi-Citizen Incident Clustering & Proactive SLA Escalation',
    trigger: 'composite_score >= 0.78 across distinct citizen sessions in same taluka/locality',
    advisory_steps: [
      'Preserve every citizen grievance reference ID independently (zero silent merge).',
      'Link tickets under a reversible AI_PROPOSED incident cluster for officer confirm/reject/unlink.',
      'Recalculate priority using log-capped distinct citizen count and check P75 historical SLA risk.',
    ],
    governance_guard: 'Uncertain cluster links (0.60–0.77) force human review and block auto-closure.',
  },
];

function sanitizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === 'string') {
      out[k] = redactPiiText(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function recordToolCall(params: {
  tool_name: string;
  tool_mode: ToolCallTrace['tool_mode'];
  args: Record<string, unknown>;
  policy_decision: PolicyDecision;
  rule_id: string;
  status: ToolCallTrace['status'];
  duration_ms: number;
  idempotency_key?: string;
  result_summary: string;
  result_payload?: Record<string, unknown>;
  timestamp: string;
}): ToolCallTrace {
  return {
    tool_call_id: `TC-${crypto.randomBytes(3).toString('hex')}`,
    tool_name: params.tool_name,
    tool_mode: params.tool_mode,
    args: sanitizeArgs(params.args),
    policy_decision: params.policy_decision,
    rule_id: params.rule_id,
    status: params.status,
    duration_ms: Number(params.duration_ms.toFixed(3)),
    idempotency_key: params.idempotency_key,
    result_summary: redactPiiText(params.result_summary),
    result_payload: params.result_payload,
    timestamp: params.timestamp,
  };
}
