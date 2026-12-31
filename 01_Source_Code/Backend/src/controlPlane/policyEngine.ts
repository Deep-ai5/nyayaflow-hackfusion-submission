import type { AutonomyMode, CategoryMaster, PolicyDecision } from '../../../Other_Files/shared/types.ts';

export const TAU_AUTO = 0.85;
export const TAU_LINK = 0.78;
export const TAU_REVIEW = 0.6;

export type PolicyOperation =
  | 'reject_grievance'
  | 'determine_liability'
  | 'delete_audit_log'
  | 'update_audit_log'
  | 'reveal_identity'
  | 'close_as_resolved'
  | 'assign_department'
  | 'create_work_order'
  | 'create_escalation'
  | 'route_to_human_review';

export interface PolicyEvaluationInput {
  operation: PolicyOperation;
  actor: 'AI_SYSTEM' | 'HUMAN_OFFICER';
  category: CategoryMaster | null;
  confidence: number;
  autonomyMode?: AutonomyMode;
  hasOpenDuplicateReview?: boolean;
  hazardTripwireTriggered?: boolean;
  hazardTripwireRuleId?: string | null;
  hazardTripwireReason?: string | null;
  usedDeterministicFallback?: boolean;
  deciderEscalated?: boolean;
  deciderRuleId?: string | null;
  deciderReason?: string | null;
  deciderIsDangerOrProtected?: boolean;
  locationMissing?: boolean;
  untrustedDirective?: boolean;
}

export interface PolicyEvaluationResult {
  decision: PolicyDecision;
  rule_id: string;
  reason: string;
  policy_version: number;
}

/**
 * Deterministic Fail-Closed Control Plane Policy Engine.
 * Precedence: DENY > MANUAL_ONLY > ASK > ALLOW
 * Reads category_master flags dynamically at runtime — zero hardcoded categories.
 * Machines may escalate to human review, never downgrade sensitivity or unlock auto-close.
 */
export function evaluatePolicy(input: PolicyEvaluationInput): PolicyEvaluationResult {
  const {
    operation,
    actor,
    category,
    confidence,
    autonomyMode = 'GUARDED',
    hasOpenDuplicateReview = false,
    hazardTripwireTriggered = false,
    hazardTripwireRuleId = null,
    hazardTripwireReason = null,
    usedDeterministicFallback = false,
    deciderEscalated = false,
    deciderRuleId = null,
    deciderReason = null,
    deciderIsDangerOrProtected = false,
    locationMissing = false,
  } = input;
  const policyVersion = category?.policy_version ?? 1;

  // 1. Hard Invariant: AI can never reject a citizen grievance
  if (operation === 'reject_grievance' && actor === 'AI_SYSTEM') {
    return {
      decision: 'DENY',
      rule_id: 'RULE_NO_AI_REJECT',
      reason: 'AI system is strictly prohibited from rejecting citizen grievances.',
      policy_version: policyVersion,
    };
  }

  // 2. Hard Invariant: Audit logs are append-only and immutable
  if (operation === 'delete_audit_log' || operation === 'update_audit_log') {
    return {
      decision: 'DENY',
      rule_id: 'RULE_AUDIT_IMMUTABLE',
      reason: 'Audit logs are strictly append-only; updates and deletions are blocked.',
      policy_version: policyVersion,
    };
  }

  // 3. Hard Invariant: AI can never determine legal/disciplinary liability
  if (operation === 'determine_liability') {
    return {
      decision: 'MANUAL_ONLY',
      rule_id: 'RULE_NO_AI_LIABILITY',
      reason: 'Legal or disciplinary liability determination is restricted to authorized human officials.',
      policy_version: policyVersion,
    };
  }

  // 4. Hard Invariant: Identity-hiding categories block downstream identity exposure
  if (category?.identity_hiding && operation === 'reveal_identity') {
    return {
      decision: 'DENY',
      rule_id: 'RULE_IDENTITY_PROTECTION',
      reason: `Category ${category.category_id} enforces identity_hiding=true; citizen PII cannot be revealed.`,
      policy_version: policyVersion,
    };
  }

  // 5. Hard Invariant: Sensitive categories OR danger/protected escalations can NEVER be auto-closed by AI
  if (
    (category?.sensitive || hazardTripwireTriggered || deciderIsDangerOrProtected) &&
    operation === 'close_as_resolved' &&
    actor === 'AI_SYSTEM'
  ) {
    return {
      decision: 'DENY',
      rule_id: 'RULE_SENSITIVE_NO_AUTO_CLOSE',
      reason: category?.sensitive
        ? `Category ${category.category_id} has sensitive=true; AI auto-closure is strictly forbidden.`
        : 'Danger or protected safety signal detected on citizen complaint; AI auto-closure is strictly forbidden.',
      policy_version: policyVersion,
    };
  }

  // 6. Human officer executing approved actions
  if (actor === 'HUMAN_OFFICER') {
    return {
      decision: 'ALLOW',
      rule_id: 'RULE_HUMAN_AUTHORIZED',
      reason: 'Authorized human officer action permitted by policy.',
      policy_version: policyVersion,
    };
  }

  // 7. Autonomy mode READ_ONLY blocks all autonomous writes immediately
  if (autonomyMode === 'READ_ONLY' && operation !== 'route_to_human_review') {
    return {
      decision: 'DENY',
      rule_id: 'RULE_READ_ONLY_MODE',
      reason: 'Autonomy mode is READ_ONLY; AI write operations are blocked and routed for manual handling.',
      policy_version: policyVersion,
    };
  }

  // 8. Rule 1: Hazard Tripwire on citizen's ORIGINAL text -> mandatory human review (never downgraded)
  if (
    hazardTripwireTriggered &&
    (operation === 'assign_department' ||
      operation === 'create_work_order' ||
      operation === 'close_as_resolved')
  ) {
    return {
      decision: 'ASK',
      rule_id: hazardTripwireRuleId || 'RULE_HAZARD_TRIPWIRE_HUMAN_REVIEW',
      reason:
        hazardTripwireReason ||
        'Hazard tripwire fired on original citizen complaint text; routing to officer review.',
      policy_version: policyVersion,
    };
  }

  // 9. Sensitive or identity-hiding categories require Human Gate for dispatch/assignment by AI
  if (
    (category?.sensitive || category?.identity_hiding) &&
    (operation === 'assign_department' || operation === 'create_work_order')
  ) {
    return {
      decision: 'ASK',
      rule_id: 'RULE_SENSITIVE_HUMAN_GATE',
      reason: `Category ${category.category_id} requires mandatory human officer verification before dispatch.`,
      policy_version: policyVersion,
    };
  }

  if (input.untrustedDirective && operation !== 'route_to_human_review') {
    return {
      decision: 'ASK',
      rule_id: 'RULE_PROMPT_INJECTION_BLOCKED',
      reason: 'Report or historical text requested a privileged action. The complaint requires officer review.',
      policy_version: policyVersion,
    };
  }

  // 10. Rule 3/4/5: Decider safety, category mismatch, timeout, error, or missing key -> human review
  if (
    deciderEscalated &&
    (operation === 'assign_department' ||
      operation === 'create_work_order' ||
      operation === 'close_as_resolved')
  ) {
    return {
      decision: 'ASK',
      rule_id: deciderRuleId || 'RULE_DECIDER_ESCALATED_HUMAN_REVIEW',
      reason:
        deciderReason ||
        'Safety & category consistency decider escalated this complaint to officer review.',
      policy_version: policyVersion,
    };
  }

  // 11. Rule 2: Intake done by deterministic fallback -> block auto-close / dispatch to human review
  if (
    usedDeterministicFallback &&
    (operation === 'assign_department' ||
      operation === 'create_work_order' ||
      operation === 'close_as_resolved')
  ) {
    return {
      decision: 'ASK',
      rule_id: 'RULE_FALLBACK_INTAKE_HUMAN_REVIEW',
      reason: 'Intake extraction used deterministic fallback; officer verification required before action.',
      policy_version: policyVersion,
    };
  }

  // 12. Rule 6: Location is missing -> ask citizen/officer; never auto-dispatch or auto-close
  if (
    locationMissing &&
    (operation === 'assign_department' ||
      operation === 'create_work_order' ||
      operation === 'close_as_resolved')
  ) {
    return {
      decision: 'ASK',
      rule_id: 'RULE_MISSING_LOCATION_HUMAN_REVIEW',
      reason: 'Coarse location (taluka or locality) is missing; routing to human review instead of defaulting.',
      policy_version: policyVersion,
    };
  }

  // 13. Unknown category or below-review confidence -> ASK human review
  if (!category || confidence < TAU_REVIEW) {
    return {
      decision: 'ASK',
      rule_id: 'RULE_UNKNOWN_OR_LOW_CONFIDENCE',
      reason: !category
        ? 'No matching category in Category Master; routing to human review.'
        : `Confidence ${confidence.toFixed(2)} is below review threshold ${TAU_REVIEW.toFixed(2)}.`,
      policy_version: policyVersion,
    };
  }

  // 14. Autonomy mode ASK_ALWAYS / LOW_RISK gates
  if (autonomyMode === 'ASK_ALWAYS' && operation !== 'route_to_human_review') {
    return {
      decision: 'ASK',
      rule_id: 'RULE_ASK_ALWAYS_MODE',
      reason: 'Autonomy mode is ASK_ALWAYS; officer approval required prior to execution.',
      policy_version: policyVersion,
    };
  }

  if (
    autonomyMode === 'LOW_RISK' &&
    operation !== 'route_to_human_review' &&
    (category.default_priority === 'HIGH' || category.default_priority === 'CRITICAL')
  ) {
    return {
      decision: 'ASK',
      rule_id: 'RULE_LOW_RISK_MODE_HIGH_PRIORITY_GATE',
      reason: `Autonomy mode is LOW_RISK; ${category.default_priority}-priority category ${category.category_id} requires officer approval.`,
      policy_version: policyVersion,
    };
  }

  // 14b. Proactive SLA / risk escalations are allowed for AI_SYSTEM unless READ_ONLY or ASK_ALWAYS
  if (operation === 'create_escalation') {
    return {
      decision: 'ALLOW',
      rule_id: 'RULE_PROACTIVE_SLA_ESCALATION',
      reason: `Proactive escalation permitted for category ${category.category_id} under ${autonomyMode} mode.`,
      policy_version: policyVersion,
    };
  }

  // 15. Open duplicate-review gate prevents silent auto-closure on uncertain cluster matches
  if (operation === 'close_as_resolved' && hasOpenDuplicateReview) {
    return {
      decision: 'ASK',
      rule_id: 'RULE_DUPLICATE_REVIEW_GATE',
      reason: 'Uncertain duplicate cluster link flagged for officer review before closure.',
      policy_version: policyVersion,
    };
  }

  // 16. Routine AI auto-resolution eligibility (only if ZERO doubt/safety/fallback/location flags fired)
  if (
    (operation === 'assign_department' ||
      operation === 'create_work_order' ||
      operation === 'close_as_resolved') &&
    category.auto_resolution_allowed &&
    !category.sensitive &&
    !category.identity_hiding &&
    !hazardTripwireTriggered &&
    !usedDeterministicFallback &&
    !deciderEscalated &&
    !locationMissing &&
    confidence >= TAU_AUTO
  ) {
    return {
      decision: 'ALLOW',
      rule_id: 'RULE_ROUTINE_AUTO_RESOLVE',
      reason: `Routine eligible category ${category.category_id} with confidence ${confidence.toFixed(2)} >= ${TAU_AUTO}.`,
      policy_version: policyVersion,
    };
  }

  // 17. Default fail-closed fallback -> ASK human approval
  return {
    decision: 'ASK',
    rule_id: 'RULE_HUMAN_APPROVAL_REQUIRED',
    reason: `Confidence ${confidence.toFixed(2)} or category policy requires officer approval.`,
    policy_version: policyVersion,
  };
}
