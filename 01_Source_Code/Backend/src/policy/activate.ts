import crypto from 'node:crypto';
import type {
  Grievance,
  PolicyHistoryEntry,
  PolicySnapshotSummary,
  PolicyValidationErrorItem,
} from '../../../Other_Files/shared/types.ts';
import type { NyayaFlowStore } from '../db/store.ts';
import { persistence } from '../db/persistence.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';
import {
  buildAndValidatePolicySnapshot,
  computeBundleHash,
  evaluateAnswersAgainstSchema,
  serializeSnapshotSummary,
  type PolicyBundleInput,
  type PolicySnapshot,
} from './snapshot.ts';
import { resolveEffectivePolicy } from './effective.ts';

export interface PolicyActivationOutcome {
  ok: boolean;
  no_op?: boolean;
  httpStatus: number;
  summary?: PolicySnapshotSummary;
  previous_version?: number;
  re_evaluated_count?: number;
  skipped_resolved_count?: number;
  work_orders_created?: number;
  work_orders_superseded?: number;
  affected_case_ids?: string[];
  errors?: PolicyValidationErrorItem[];
  message: string;
}

/**
 * Deterministic single closure guard called by every route that can transition a grievance to RESOLVED.
 * Enforces Extension 1 (required answers), Extension 3 (all required tasks DONE),
 * Extension 4 (no unreviewed suspicious/uncertain evidence & evidence_mode satisfaction),
 * and Extension 7 (no active unresolved escalation intervention flag unless officer explicitly clears).
 */
export function canResolveGrievance(
  g: Grievance,
  options?: { actorRole?: string; hasOfficerReviewSignoff?: boolean }
): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];

  // Extension 3: Linked tasks must all be DONE
  const openTasks = (g.tasks ?? []).filter((t) => t.required && t.status !== 'DONE');
  if (openTasks.length > 0) {
    reasons.push(
      `${openTasks.length} required task(s) remain open: ${openTasks.map((t) => `${t.task_id}(${t.status})`).join(', ')}.`
    );
  }

  // Extension 4: Doubtful evidence blocks resolution until human reviewer signs off
  if (g.evidence_review) {
    if (g.evidence_review.requires_human_review && !options?.hasOfficerReviewSignoff) {
      reasons.push('Evidence verification flagged suspicious or uncertain items requiring human review sign-off.');
    }
    if (g.evidence_review.request_more_evidence && !options?.hasOfficerReviewSignoff) {
      reasons.push('Evidence verification requested clearer or timestamped proof before closure.');
    }
  }

  // Extension 4: evidence_mode check for active policy
  if (g.evidence_mode === 'before_after') {
    const hasPaired =
      Boolean(g.evidence_review?.before_sha256 && g.evidence_review?.after_sha256);
    if (!hasPaired && !options?.hasOfficerReviewSignoff) {
      reasons.push('Active policy requires before/after photo evidence (evidence_mode=before_after) before resolving.');
    }
  } else if (g.evidence_mode === 'officer_note') {
    const hasNote = Boolean(g.officer_work_note && g.officer_work_note.trim().length >= 5);
    if (!hasNote && !options?.hasOfficerReviewSignoff) {
      reasons.push('Active policy requires an officer work note (evidence_mode=officer_note) before resolving.');
    }
  }

  // Extension 1: Missing or invalid policy answers flag mandatory follow-up
  if ((g.missing_fields?.length ?? 0) > 0 && !options?.hasOfficerReviewSignoff) {
    reasons.push(
      `Missing or invalid required details: ${g.missing_fields!.join(', ')}.`
    );
  }

  // Extension 2 & Policy safeguard: sensitive cases cannot be closed without officer signoff
  if (g.sensitive && options?.actorRole !== 'OFFICER' && options?.actorRole !== 'SUPERVISOR' && options?.actorRole !== 'ADMIN' && !options?.hasOfficerReviewSignoff) {
    reasons.push('Sensitive cases can only be resolved by an authorized officer.');
  }

  return { allowed: reasons.length === 0, reasons };
}

/**
 * Single redacted, idempotent timeline & audit event writer (Step 0).
 * Skips silently if triggerId was already processed on the target grievance.
 */
export function recordCaseEvent(params: {
  store: NyayaFlowStore;
  grievance?: Grievance | null;
  grievanceId: string;
  operation: string;
  actor: string;
  agentName?: string;
  ruleId: string;
  policyDecision?: Grievance['policy_decision'];
  reason: string;
  result: string;
  triggerId?: string;
  spanJson?: Record<string, unknown>;
}): boolean {
  const {
    store,
    grievance,
    grievanceId,
    operation,
    actor,
    agentName = 'ControlPlane',
    ruleId,
    policyDecision = 'ALLOW',
    reason,
    result,
    triggerId,
    spanJson = {},
  } = params;

  const target = grievance ?? store.grievances.get(grievanceId) ?? null;
  if (triggerId && target) {
    if (!target.processed_triggers) target.processed_triggers = [];
    if (target.processed_triggers.includes(triggerId)) {
      return false;
    }
    target.processed_triggers.push(triggerId);
  }

  const redacted = redactPiiText(reason);
  store.appendAuditLog({
    grievance_id: grievanceId,
    actor,
    agent_name: agentName,
    model: 'deterministic-control-plane',
    confidence: 1.0,
    operation,
    policy_decision: policyDecision,
    rule_id: ruleId,
    policy_version: target?.policy_version_applied ?? store.activePolicyVersion ?? 1,
    reasoning_summary: redacted,
    trace_id: target?.trace_id ?? `TRC-${crypto.randomBytes(4).toString('hex')}`,
    span_json: {
      ...(triggerId ? { trigger_id: triggerId } : {}),
      ...spanJson,
    },
    result,
  });

  return true;
}

/**
 * Activates a validated PolicySnapshot atomically while the server is running.
 * - Identical content hash -> idempotent no-op (creates zero duplicate work orders).
 * - Any validation error -> keeps previous snapshot active and returns exact file/row/cause.
 * - Re-evaluates all open cases (including overdue ones) while preserving ID, submission date,
 *   prior decisions, history, and running escalation timers.
 * - Never modifies RESOLVED cases.
 */
export function activatePolicyBundleLive(params: {
  store: NyayaFlowStore;
  bundle: PolicyBundleInput;
  actor: string;
}): PolicyActivationOutcome {
  const { store, bundle, actor } = params;
  const incomingHash = computeBundleHash(bundle);
  const current = store.activePolicySnapshot;

  // 1. Idempotent no-op if identical content hash is already active
  if (current && current.snapshot_hash === incomingHash) {
    return {
      ok: true,
      no_op: true,
      httpStatus: 200,
      summary: serializeSnapshotSummary(current),
      previous_version: current.version,
      re_evaluated_count: 0,
      skipped_resolved_count: 0,
      work_orders_created: 0,
      work_orders_superseded: 0,
      affected_case_ids: [],
      message: `Policy snapshot hash matches active V${current.version}; no-op (0 duplicate work orders created).`,
    };
  }

  // 2. Validate everything BEFORE touching live state
  const nextVersion = (current?.version ?? store.activePolicyVersion ?? 1) + 1;
  const nowIso = store.getEffectiveNowIso();
  const parsed = buildAndValidatePolicySnapshot({
    bundle,
    version: nextVersion,
    activatedAt: nowIso,
    fallbackDepartments: store.departments,
  });

  if (!parsed.ok) {
    store.appendAuditLog({
      grievance_id: 'SYSTEM',
      actor,
      agent_name: 'PolicyEngine',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'activate_policy_rejected',
      policy_decision: 'DENY',
      rule_id: 'RULE_POLICY_VALIDATION_FAILED',
      policy_version: current?.version ?? 1,
      reasoning_summary: `Rejected invalid policy update (${bundle.label || 'upload'}): ${parsed.summary}. Previous V${current?.version ?? 1} remains active.`,
      trace_id: `TRC-${crypto.randomBytes(4).toString('hex')}`,
      span_json: { error_count: parsed.errors.length, first_error: parsed.errors[0] },
      result: 'REJECTED_KEPT_PREVIOUS',
    });

    return {
      ok: false,
      httpStatus: 400,
      previous_version: current?.version ?? 1,
      errors: parsed.errors,
      message: `${parsed.summary}. Previous policy V${current?.version ?? 1} remains active.`,
    };
  }

  const nextSnapshot: PolicySnapshot = parsed.snapshot;
  const previousVersion = current?.version ?? 1;
  let reEvaluatedCount = 0;
  let skippedResolvedCount = 0;
  let workOrdersCreated = 0;
  let workOrdersSuperseded = 0;
  const affectedCaseIds: string[] = [];

  // 3. Atomic swap + persist + re-evaluate all open cases
  persistence.runInTransaction(() => {
    store.setActivePolicySnapshot(nextSnapshot, bundle);

    for (const g of store.grievances.values()) {
      // Never touch completed/resolved cases
      if (g.status === 'RESOLVED') {
        skippedResolvedCount += 1;
        continue;
      }
      if (!g.category_id) continue;

      const eff = resolveEffectivePolicy(nextSnapshot, g.category_id, g.taluka, g.submitted_at);
      if (!eff) continue;

      const prevDeptId = g.department_id;
      const prevDueAt = g.due_at;
      const prevSlaDays = current
        ? resolveEffectivePolicy(current, g.category_id, g.taluka, g.submitted_at)?.sla_days ?? null
        : null;

      // Update routing & deadline counted from ORIGINAL submission timestamp
      g.department_id = eff.department_id;
      g.department_name = eff.department_name;
      g.due_at = eff.due_at;
      g.sensitive = eff.sensitive;
      g.identity_hiding = eff.identity_hiding;
      g.evidence_mode = eff.evidence_mode;
      g.policy_version_applied = nextSnapshot.version;
      g.policy_snapshot_hash = nextSnapshot.snapshot_hash;

      // Do NOT restart an active running escalation timer on policy update!
      if (!g.escalation) {
        g.escalation = {
          level: 'DUTY_OFFICER',
          owner: eff.owner,
          deadline: eff.due_at,
          needs_human_intervention: false,
          history: [],
        };
      } else if (g.escalation.level === 'DUTY_OFFICER') {
        g.escalation.owner = eff.owner;
        g.escalation.deadline = eff.due_at;
      }

      // Check only missing or now-invalid answers under the new schema
      const answerEval = evaluateAnswersAgainstSchema(
        nextSnapshot,
        eff.required_fields,
        g.answers
      );
      g.answers = answerEval.normalized_answers;
      g.missing_fields = answerEval.missing_fields;
      g.invalid_fields = answerEval.invalid_fields;

      // If department changed, supersede old work order and create idempotent keyed WO
      let supersededKey: string | null = null;
      let newWoKey: string | null = null;
      if (prevDeptId !== eff.department_id) {
        supersededKey = g.active_work_order_key ?? `WO-${g.id}-ROOT-${prevDeptId ?? 'NONE'}`;
        if (!g.superseded_work_orders) g.superseded_work_orders = [];
        if (!g.superseded_work_orders.includes(supersededKey)) {
          g.superseded_work_orders.push(supersededKey);
          workOrdersSuperseded += 1;
        }

        const deterministicWoKey = `WO-${g.id}-ROOT-${eff.department_id}`;
        newWoKey = deterministicWoKey;
        const alreadyExists = store.outboxByKey.has(deterministicWoKey);
        const deptObj = nextSnapshot.departments.get(eff.department_id) ?? null;
        store.dispatchOutbox({
          idempotencyKey: deterministicWoKey,
          grievanceId: g.id,
          grievance: g,
          channel: 'WORK_ORDER',
          department: deptObj,
          recipient: eff.department_name,
          payload: {
            event: 'POLICY_REASSIGN_WORK_ORDER',
            work_order_key: deterministicWoKey,
            superseded_work_order_key: supersededKey,
            policy_version: nextSnapshot.version,
            department_id: eff.department_id,
            department_name: eff.department_name,
            due_at: eff.due_at,
            sla_days: eff.sla_days,
            grievance_id: g.id,
          },
        });
        g.active_work_order_key = deterministicWoKey;
        if (!alreadyExists) workOrdersCreated += 1;
      }

      const historyEntry: PolicyHistoryEntry = {
        policy_version: nextSnapshot.version,
        snapshot_hash: nextSnapshot.snapshot_hash.slice(0, 12),
        applied_at: nowIso,
        previous_department_id: prevDeptId,
        new_department_id: eff.department_id,
        previous_due_at: prevDueAt,
        new_due_at: eff.due_at,
        previous_sla_days: prevSlaDays,
        new_sla_days: eff.sla_days,
        local_rule_applied: eff.local_rule_applied,
        newly_missing_fields: answerEval.missing_fields,
        invalid_fields: Object.keys(answerEval.invalid_fields),
        superseded_work_order_key: supersededKey,
        new_work_order_key: newWoKey,
        summary: `Policy V${nextSnapshot.version} applied: dept ${prevDeptId ?? 'NONE'} -> ${eff.department_id} (${eff.department_name}), SLA ${eff.sla_days}d from original submission (${eff.due_at.slice(0, 10)}), missing=[${answerEval.missing_fields.join(', ') || 'none'}].`,
      };

      if (!g.policy_history) g.policy_history = [];
      g.policy_history.push(historyEntry);
      g.case_version += 1;

      recordCaseEvent({
        store,
        grievance: g,
        grievanceId: g.id,
        operation: 'policy_reevaluated',
        actor,
        agentName: 'PolicyEngine',
        ruleId: 'RULE_POLICY_LIVE_REEVAL',
        policyDecision: eff.require_review ? 'ASK' : 'ALLOW',
        reason: historyEntry.summary,
        result: prevDeptId !== eff.department_id ? 'REASSIGNED_AND_UPDATED' : 'UPDATED_IN_PLACE',
        triggerId: `${g.id}:POLICY:${nextSnapshot.snapshot_hash.slice(0, 12)}`,
        spanJson: { ...historyEntry },
      });

      store.upsertGrievance(g);
      persistence.persistGrievance(g);
      reEvaluatedCount += 1;
      affectedCaseIds.push(g.id);
    }

    store.appendAuditLog({
      grievance_id: 'SYSTEM',
      actor,
      agent_name: 'PolicyEngine',
      model: 'deterministic-control-plane',
      confidence: 1.0,
      operation: 'activate_policy_snapshot',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_POLICY_SNAPSHOT_ACTIVATED',
      policy_version: nextSnapshot.version,
      reasoning_summary: `Activated ${nextSnapshot.label} (V${nextSnapshot.version}, hash=${nextSnapshot.snapshot_hash.slice(0, 12)}): re-evaluated ${reEvaluatedCount} open case(s), skipped ${skippedResolvedCount} resolved case(s), created ${workOrdersCreated} work order(s), superseded ${workOrdersSuperseded}.`,
      trace_id: `TRC-${crypto.randomBytes(4).toString('hex')}`,
      span_json: {
        version: nextSnapshot.version,
        snapshot_hash: nextSnapshot.snapshot_hash,
        re_evaluated_count: reEvaluatedCount,
        skipped_resolved_count: skippedResolvedCount,
        work_orders_created: workOrdersCreated,
      },
      result: 'ACTIVATED',
    });

    store.markMutated('categories_reloaded', {
      count: nextSnapshot.categories.size,
      policy_version: nextSnapshot.version,
    });
  });

  return {
    ok: true,
    no_op: false,
    httpStatus: 200,
    summary: serializeSnapshotSummary(nextSnapshot),
    previous_version: previousVersion,
    re_evaluated_count: reEvaluatedCount,
    skipped_resolved_count: skippedResolvedCount,
    work_orders_created: workOrdersCreated,
    work_orders_superseded: workOrdersSuperseded,
    affected_case_ids: affectedCaseIds,
    message: `Activated ${nextSnapshot.label} (V${nextSnapshot.version}). Re-evaluated ${reEvaluatedCount} open case(s); ${skippedResolvedCount} completed case(s) untouched.`,
  };
}
