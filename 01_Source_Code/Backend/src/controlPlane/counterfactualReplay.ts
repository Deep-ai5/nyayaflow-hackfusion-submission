import type {
  AutonomyMode,
  CategoryMaster,
  CounterfactualPolicyProfileId,
  CounterfactualReplayResult,
  Grievance,
} from '../../../Other_Files/shared/types.ts';
import { computeApprovalPayloadHash } from './approvalGate.ts';
import { evaluatePolicy } from './policyEngine.ts';
import { computePriority } from './priorityEngine.ts';
import { redactPayloadForIdentityHiding, redactPiiText } from './redactor.ts';

export interface CounterfactualProfileSpec {
  id: CounterfactualPolicyProfileId;
  label: string;
  short_label: string;
  description: string;
}

export const COUNTERFACTUAL_PROFILES: CounterfactualProfileSpec[] = [
  {
    id: 'STANDARD_V1',
    label: 'Standard District Policy v1.0',
    short_label: 'Standard v1.0',
    description: 'Evaluates against the live Category Master flags and GUARDED autonomy rules.',
  },
  {
    id: 'MONSOON_EMERGENCY_V2',
    label: 'Strict Monsoon Emergency Policy v2.1',
    short_label: 'Monsoon v2.1',
    description:
      'Elevates water, drainage, road, electricity, and health hazards to sensitive=true, 1-day SLA, CRITICAL floor, and disables AI auto-closure.',
  },
  {
    id: 'ELECTION_MCC_V2',
    label: 'Election Model Code of Conduct v2.1',
    short_label: 'Election MCC v2.1',
    description:
      'Activates ASK_ALWAYS human sign-off on all write actions and enforces whistleblower identity masking across sensitive & public-benefit tickets.',
  },
  {
    id: 'LOW_RISK_ONLY',
    label: 'Low-Risk Autonomy Only v2.0',
    short_label: 'Low-Risk Only',
    description:
      'Permits AI auto-resolution exclusively on LOW/MEDIUM priority routine categories; HIGH and CRITICAL categories pause for officer sign-off.',
  },
];

const MONSOON_HAZARD_CATEGORIES = new Set([
  'C001',
  'C003',
  'C004',
  'C005',
  'C008',
  'C009',
  'C010',
  'C011',
  'C012',
]);

function deriveCounterfactualPolicy(params: {
  profileId: CounterfactualPolicyProfileId;
  category: CategoryMaster | null;
  currentAutonomyMode: AutonomyMode;
}): {
  category: CategoryMaster | null;
  autonomyMode: AutonomyMode;
} {
  const { profileId, category, currentAutonomyMode } = params;
  if (!category) {
    return {
      category: null,
      autonomyMode: profileId === 'ELECTION_MCC_V2' ? 'ASK_ALWAYS' : currentAutonomyMode,
    };
  }

  if (profileId === 'STANDARD_V1') {
    return {
      category: { ...category },
      autonomyMode: 'GUARDED',
    };
  }

  if (profileId === 'MONSOON_EMERGENCY_V2') {
    const isMonsoonRisk =
      MONSOON_HAZARD_CATEGORIES.has(category.category_id) ||
      /water|drain|flood|electric|road|health|sanitation/i.test(
        `${category.category} ${category.subcategory}`
      );
    return {
      category: {
        ...category,
        sensitive: isMonsoonRisk ? true : category.sensitive,
        auto_resolution_allowed: isMonsoonRisk ? false : category.auto_resolution_allowed,
        sla_days: isMonsoonRisk ? 1 : Math.max(1, Math.min(category.sla_days, 2)),
        default_priority: isMonsoonRisk ? 'CRITICAL' : category.default_priority,
        policy_version: category.policy_version + 10,
      },
      autonomyMode: 'GUARDED',
    };
  }

  if (profileId === 'ELECTION_MCC_V2') {
    return {
      category: {
        ...category,
        identity_hiding: true,
        auto_resolution_allowed: false,
        policy_version: category.policy_version + 20,
      },
      autonomyMode: 'ASK_ALWAYS',
    };
  }

  // LOW_RISK_ONLY
  return {
    category: {
      ...category,
      policy_version: category.policy_version + 5,
    },
    autonomyMode: 'LOW_RISK',
  };
}

/**
 * Pure deterministic Policy Time-Machine & Counterfactual Replay Engine.
 * Re-evaluates the exact extracted citizen payload under an alternate policy version
 * with ZERO LLM calls, returning a new SHA-256 payload digest and full verdict diff.
 */
export function runCounterfactualReplay(params: {
  grievance: Grievance;
  category: CategoryMaster | null;
  currentAutonomyMode: AutonomyMode;
  profileId: CounterfactualPolicyProfileId;
  distinctCitizensInIncident?: number;
  hasOpenDuplicateReview?: boolean;
}): CounterfactualReplayResult {
  const startedAt = performance.now();
  const {
    grievance,
    category,
    currentAutonomyMode,
    profileId,
    distinctCitizensInIncident = grievance.priority_breakdown?.distinct_citizens ?? 1,
    hasOpenDuplicateReview = false,
  } = params;

  const spec =
    COUNTERFACTUAL_PROFILES.find((p) => p.id === profileId) ?? COUNTERFACTUAL_PROFILES[0];

  // Baseline evaluation using current live category & autonomy mode
  const baselineEval = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category,
    confidence: grievance.confidence,
    autonomyMode: currentAutonomyMode,
    hasOpenDuplicateReview,
  });

  const baselinePriority = computePriority({
    text: `${grievance.original_text} ${grievance.normalized_english_query}`,
    urgency: grievance.urgency,
    category,
    distinctCitizensInIncident,
    communityScope: grievance.normalized_english_query.toLowerCase().includes('residents'),
  });

  const basePayload = redactPayloadForIdentityHiding(
    {
      grievance_id: grievance.id,
      department_id: grievance.department_id,
      department_name: grievance.department_name,
      taluka: grievance.taluka,
      locality: grievance.locality,
      summary: redactPiiText(grievance.ai_summary),
    },
    category?.identity_hiding ?? grievance.identity_hiding
  );

  const baselineHash = computeApprovalPayloadHash({
    grievance_id: grievance.id,
    proposed_action: 'assign_department_and_dispatch',
    action_payload: basePayload,
    case_version: grievance.case_version,
    policy_version: category?.policy_version ?? 1,
  });

  // Counterfactual evaluation (0 LLM calls)
  const cfConfig = deriveCounterfactualPolicy({
    profileId: spec.id,
    category,
    currentAutonomyMode,
  });

  const cfEval = evaluatePolicy({
    operation: 'create_work_order',
    actor: 'AI_SYSTEM',
    category: cfConfig.category,
    confidence: grievance.confidence,
    autonomyMode: cfConfig.autonomyMode,
    hasOpenDuplicateReview,
  });

  const cfPriority = computePriority({
    text: `${grievance.original_text} ${grievance.normalized_english_query}`,
    urgency: grievance.urgency,
    category: cfConfig.category,
    distinctCitizensInIncident,
    communityScope: grievance.normalized_english_query.toLowerCase().includes('residents'),
  });

  const cfPayload = redactPayloadForIdentityHiding(
    {
      grievance_id: grievance.id,
      department_id: grievance.department_id,
      department_name: grievance.department_name,
      taluka: grievance.taluka,
      locality: grievance.locality,
      summary: redactPiiText(grievance.ai_summary),
      policy_profile: spec.id,
    },
    cfConfig.category?.identity_hiding ?? grievance.identity_hiding
  );

  const cfHash = computeApprovalPayloadHash({
    grievance_id: grievance.id,
    proposed_action: 'assign_department_and_dispatch',
    action_payload: cfPayload,
    case_version: grievance.case_version,
    policy_version: cfConfig.category?.policy_version ?? 1,
  });

  const elapsedMs = Number(Math.max(0.1, performance.now() - startedAt).toFixed(2));

  const baselineSla = category?.sla_days ?? 5;
  const cfSla = cfConfig.category?.sla_days ?? 5;
  const baselineSensitive = category?.sensitive ?? grievance.sensitive;
  const cfSensitive = cfConfig.category?.sensitive ?? grievance.sensitive;
  const baselineIdentity = category?.identity_hiding ?? grievance.identity_hiding;
  const cfIdentity = cfConfig.category?.identity_hiding ?? grievance.identity_hiding;
  const baselineAuto = category?.auto_resolution_allowed ?? false;
  const cfAuto = cfConfig.category?.auto_resolution_allowed ?? false;

  const changedFields: string[] = [];
  if (baselineEval.decision !== cfEval.decision) {
    changedFields.push(`decision: ${baselineEval.decision} -> ${cfEval.decision}`);
  }
  if (baselineEval.rule_id !== cfEval.rule_id) {
    changedFields.push(`rule: ${baselineEval.rule_id} -> ${cfEval.rule_id}`);
  }
  if (baselinePriority.band !== cfPriority.band) {
    changedFields.push(`priority: ${baselinePriority.band} -> ${cfPriority.band}`);
  }
  if (baselineSla !== cfSla) {
    changedFields.push(`sla_days: ${baselineSla}d -> ${cfSla}d`);
  }
  if (baselineSensitive !== cfSensitive) {
    changedFields.push(`sensitive: ${baselineSensitive} -> ${cfSensitive}`);
  }
  if (baselineIdentity !== cfIdentity) {
    changedFields.push(`identity_hiding: ${baselineIdentity} -> ${cfIdentity}`);
  }
  if (baselineAuto !== cfAuto) {
    changedFields.push(`auto_resolution_allowed: ${baselineAuto} -> ${cfAuto}`);
  }

  return {
    grievance_id: grievance.id,
    profile_id: spec.id,
    profile_label: spec.label,
    profile_description: spec.description,
    llm_calls: 0,
    elapsed_ms: elapsedMs,
    baseline: {
      policy_decision: baselineEval.decision,
      rule_id: baselineEval.rule_id,
      priority_band: baselinePriority.band,
      priority_score: baselinePriority.total_score,
      sla_days: baselineSla,
      sensitive: baselineSensitive,
      identity_hiding: baselineIdentity,
      auto_resolution_allowed: baselineAuto,
      autonomy_mode: currentAutonomyMode,
      policy_version: category?.policy_version ?? 1,
      payload_hash: baselineHash,
    },
    counterfactual: {
      policy_decision: cfEval.decision,
      rule_id: cfEval.rule_id,
      reason: cfEval.reason,
      priority_band: cfPriority.band,
      priority_score: cfPriority.total_score,
      sla_days: cfSla,
      sensitive: cfSensitive,
      identity_hiding: cfIdentity,
      auto_resolution_allowed: cfAuto,
      autonomy_mode: cfConfig.autonomyMode,
      policy_version: cfConfig.category?.policy_version ?? 1,
      payload_hash: cfHash,
    },
    verdict_changed: baselineEval.decision !== cfEval.decision || baselineEval.rule_id !== cfEval.rule_id,
    priority_changed: baselinePriority.band !== cfPriority.band,
    sla_changed: baselineSla !== cfSla,
    hash_changed: baselineHash !== cfHash,
    changed_fields: changedFields,
  };
}
