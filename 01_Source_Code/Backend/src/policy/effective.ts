import type {
  CategoryMaster,
  DepartmentDirectory,
  EscalationHoursConfig,
  EvidenceMode,
  IntakeFieldDef,
} from '../../../Other_Files/shared/types.ts';
import { localRuleKey, type PolicySnapshot } from './snapshot.ts';

export interface EffectivePolicyResult {
  policy_version: number;
  snapshot_hash: string;
  category_id: string;
  taluka: string;
  department_id: string;
  department_name: string;
  department: DepartmentDirectory | null;
  owner: string;
  sla_days: number;
  due_at: string;
  sensitive: boolean;
  identity_hiding: boolean;
  auto_resolution_allowed: boolean;
  require_review: boolean;
  local_rule_applied: boolean;
  required_fields: string[];
  required_field_defs: IntakeFieldDef[];
  evidence_mode: EvidenceMode;
  escalation_hours: EscalationHoursConfig;
  effective_category: CategoryMaster;
}

/**
 * Pure deterministic effective-policy resolver for Extension 1.
 * Computes department, SLA due date from original submission calendar days,
 * protection flags (local rule can NEVER weaken master protection), required intake fields,
 * evidence mode, and escalation timers (defaulting to 24|12 hours for V1-V3).
 */
export function resolveEffectivePolicy(
  snapshot: PolicySnapshot,
  categoryId: string,
  taluka: string,
  submittedAtIso: string
): EffectivePolicyResult | null {
  const master = snapshot.categories.get(categoryId.trim());
  if (!master) return null;

  const localRule = snapshot.local_rules.get(localRuleKey(master.category_id, taluka));
  const departmentId = localRule?.department_id ?? master.responsible_department_id;
  const slaDays = localRule?.sla_days ?? master.sla_days;
  const department = snapshot.departments.get(departmentId) ?? null;
  const departmentName = department?.department_name ?? master.responsible_department;

  // Owner is the assigned department's duty officer
  const owner =
    localRule && department
      ? `${department.department_name} - Duty Officer (Demo)`
      : master.default_assignee || `${departmentName} - Duty Officer (Demo)`;

  // Local False NEVER removes master protection flags
  const sensitive = master.sensitive;
  const identity_hiding = master.identity_hiding;
  const auto_resolution_allowed =
    sensitive || identity_hiding || localRule?.require_review
      ? false
      : master.auto_resolution_allowed;
  const require_review =
    sensitive ||
    identity_hiding ||
    !master.auto_resolution_allowed ||
    Boolean(localRule?.require_review);

  // Calendar-day due date from original submission timestamp
  const submittedMs = Date.parse(submittedAtIso);
  const baseMs = Number.isNaN(submittedMs) ? Date.now() : submittedMs;
  const due_at = new Date(baseMs + slaDays * 24 * 60 * 60 * 1000).toISOString();

  const requiredFields = master.required_fields ?? [];
  const requiredFieldDefs = requiredFields
    .map((fid) => snapshot.fields.get(fid))
    .filter((f): f is IntakeFieldDef => Boolean(f));

  const evidence_mode: EvidenceMode = master.evidence_mode ?? 'legacy';
  const escalation_hours: EscalationHoursConfig = master.escalation_hours ?? {
    supervisor_hours: 24,
    senior_hours: 12,
  };

  const effective_category: CategoryMaster = {
    ...master,
    responsible_department_id: departmentId,
    responsible_department: departmentName,
    default_assignee: owner,
    sla_days: slaDays,
    sensitive,
    identity_hiding,
    auto_resolution_allowed,
    policy_version: snapshot.version,
    required_fields: requiredFields,
    evidence_mode,
    escalation_hours,
  };

  return {
    policy_version: snapshot.version,
    snapshot_hash: snapshot.snapshot_hash,
    category_id: master.category_id,
    taluka,
    department_id: departmentId,
    department_name: departmentName,
    department,
    owner,
    sla_days: slaDays,
    due_at,
    sensitive,
    identity_hiding,
    auto_resolution_allowed,
    require_review,
    local_rule_applied: Boolean(localRule),
    required_fields: requiredFields,
    required_field_defs: requiredFieldDefs,
    evidence_mode,
    escalation_hours,
    effective_category,
  };
}
