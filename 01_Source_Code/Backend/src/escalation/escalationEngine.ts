import type {
  EscalationHistoryEntry,
  EscalationLevel,
  Grievance,
  ReminderRecord,
} from '../../../Other_Files/shared/types.ts';
import type { NyayaFlowStore } from '../db/store.ts';
import { persistence } from '../db/persistence.ts';
import { recordCaseEvent } from '../policy/activate.ts';
import { resolveEffectivePolicy } from '../policy/effective.ts';

function nextLevel(level: EscalationLevel): EscalationLevel | null {
  if (level === 'DUTY_OFFICER') return 'SUPERVISOR';
  if (level === 'SUPERVISOR') return 'SENIOR_OFFICER';
  return null;
}

function ownerForLevel(store: NyayaFlowStore, g: Grievance, level: EscalationLevel): string {
  const deptName =
    (g.department_id && store.departments.get(g.department_id)?.department_name) ||
    g.department_name ||
    'Assigned Department';
  if (level === 'DUTY_OFFICER') return `${deptName} - Duty Officer`;
  if (level === 'SUPERVISOR') return `${deptName} - Supervisor`;
  return `${deptName} - Senior Officer`;
}

function hoursForLevel(store: NyayaFlowStore, g: Grievance, level: EscalationLevel): number {
  const snap = store.activePolicySnapshot;
  if (snap && g.category_id) {
    const eff = resolveEffectivePolicy(snap, g.category_id, g.taluka, g.submitted_at);
    if (eff) {
      if (level === 'SUPERVISOR') return eff.escalation_hours.supervisor_hours;
      if (level === 'SENIOR_OFFICER') return eff.escalation_hours.senior_hours;
    }
  }
  const cat = g.category_id ? store.categories.get(g.category_id) : undefined;
  if (level === 'SUPERVISOR') return cat?.escalation_hours?.supervisor_hours ?? 24;
  if (level === 'SENIOR_OFFICER') return cat?.escalation_hours?.senior_hours ?? 12;
  return (cat?.sla_days ?? 5) * 24;
}

export function ensureEscalationState(store: NyayaFlowStore, g: Grievance) {
  if (!g.escalation) {
    g.escalation = {
      level: 'DUTY_OFFICER',
      owner: ownerForLevel(store, g, 'DUTY_OFFICER'),
      deadline: g.due_at,
      needs_human_intervention: false,
      history: [],
    };
  }
  if (!g.processed_triggers) g.processed_triggers = [];
  return g.escalation;
}

/**
 * Single level-by-level escalation function used by BOTH the demo clock AND Postgres maintenance worker.
 * - Moves up exactly one level: DUTY_OFFICER -> SUPERVISOR -> SENIOR_OFFICER.
 * - Sets new owner, notifies them, and starts that level's timer from active policy.
 * - Trigger ID prevents double processing (`case:SLA:level:deadline` or `case:DISPUTE:<id>`).
 * - Never resets original submission age, evidence, prior deadlines, or reasons.
 * - A missed SENIOR_OFFICER deadline sets NEEDS_HUMAN_INTERVENTION.
 */
export function escalateCaseOneLevel(params: {
  store: NyayaFlowStore;
  grievance: Grievance;
  triggerType: 'DISPUTE' | 'SLA_MISSED' | 'HANDOFF_LOOP' | 'MANUAL';
  triggerId: string;
  reason: string;
  actor: string;
  nowIso?: string;
}): { escalated: boolean; skipped_duplicate?: boolean; needs_human_intervention?: boolean } {
  const { store, grievance: g, triggerType, triggerId, reason, actor } = params;
  const nowIso = params.nowIso ?? store.getEffectiveNowIso();
  const state = ensureEscalationState(store, g);

  // Idempotency guard: each trigger executes at most once
  if (g.processed_triggers!.includes(triggerId)) {
    return { escalated: false, skipped_duplicate: true };
  }

  const fromLevel = state.level;
  const prevDeadline = state.deadline ?? g.due_at;
  const targetLevel = nextLevel(fromLevel);

  if (!targetLevel) {
    // Already at SENIOR_OFFICER -> missing deadline sets NEEDS_HUMAN_INTERVENTION
    if (triggerType === 'SLA_MISSED' && !state.needs_human_intervention) {
      g.processed_triggers!.push(triggerId);
      state.needs_human_intervention = true;
      g.status = 'NEEDS_HUMAN_INTERVENTION';
      g.needs_human_attention_reason = `Senior Officer missed deadline (${prevDeadline.slice(0, 16)}): ${reason}`;
      g.case_version += 1;

      const alert = {
        alert_id: `ALT-${g.id}-INTERVENTION`,
        grievance_id: g.id,
        alert_type: 'NEEDS_HUMAN_INTERVENTION' as const,
        predicted_hours: 0,
        sla_hours: 0,
        evidence_summary: g.needs_human_attention_reason,
        created_at: nowIso,
      };
      store.alerts.set(alert.alert_id, alert);
      persistence.persistAlert(alert);

      store.dispatchOutbox({
        idempotencyKey: `${g.id}-INTERVENTION-${triggerId}`,
        grievanceId: g.id,
        grievance: g,
        channel: 'WORKFLOW_ALERT',
        recipient: state.owner,
        payload: {
          event: 'NEEDS_HUMAN_INTERVENTION',
          grievance_id: g.id,
          level: 'SENIOR_OFFICER',
          owner: state.owner,
          previous_deadline: prevDeadline,
          reason: g.needs_human_attention_reason,
        },
      });

      recordCaseEvent({
        store,
        grievance: g,
        grievanceId: g.id,
        operation: 'escalation_needs_intervention',
        actor,
        agentName: 'EscalationLadder',
        ruleId: 'RULE_SENIOR_SLA_MISSED_INTERVENTION',
        policyDecision: 'ASK',
        reason: g.needs_human_attention_reason,
        result: 'NEEDS_HUMAN_INTERVENTION',
        spanJson: { trigger_id: triggerId, previous_deadline: prevDeadline },
      });

      store.upsertGrievance(g);
      persistence.persistGrievance(g);
      return { escalated: true, needs_human_intervention: true };
    }
    return { escalated: false };
  }

  const levelHours = hoursForLevel(store, g, targetLevel);
  const baseMs = triggerType === 'SLA_MISSED' ? Date.parse(prevDeadline) || Date.parse(nowIso) : Date.parse(nowIso);
  const newDeadline = new Date(
    Math.max(Date.parse(nowIso), baseMs) + levelHours * 60 * 60 * 1000
  ).toISOString();
  const newOwner = ownerForLevel(store, g, targetLevel);

  const entry: EscalationHistoryEntry = {
    trigger_id: triggerId,
    trigger_type: triggerType,
    from_level: fromLevel,
    to_level: targetLevel,
    new_owner: newOwner,
    previous_deadline: prevDeadline,
    new_deadline: newDeadline,
    reason,
    occurred_at: nowIso,
  };

  g.processed_triggers!.push(triggerId);
  state.level = targetLevel;
  state.owner = newOwner;
  state.deadline = newDeadline;
  state.history.push(entry);
  g.case_version += 1;

  store.dispatchOutbox({
    idempotencyKey: `${g.id}-ESC-${triggerId}`,
    grievanceId: g.id,
    grievance: g,
    channel: 'WORKFLOW_ALERT',
    recipient: newOwner,
    payload: {
      event: 'GRIEVANCE_ESCALATED',
      grievance_id: g.id,
      trigger_type: triggerType,
      from_level: fromLevel,
      to_level: targetLevel,
      new_owner: newOwner,
      previous_deadline: prevDeadline,
      new_deadline: newDeadline,
      original_submitted_at: g.submitted_at,
      reason,
    },
  });

  recordCaseEvent({
    store,
    grievance: g,
    grievanceId: g.id,
    operation: 'escalation_advanced',
    actor,
    agentName: 'EscalationLadder',
    ruleId: triggerType === 'DISPUTE' ? 'RULE_ESCALATION_DISPUTE' : 'RULE_ESCALATION_SLA_BREACH',
    policyDecision: 'ASK',
    reason: `Escalated ${fromLevel} -> ${targetLevel} (${newOwner}) due to ${triggerType}. New deadline: ${newDeadline.slice(0, 16)} (+${levelHours}h). Previous deadline: ${prevDeadline.slice(0, 16)}. Reason: ${reason}`,
    result: targetLevel,
    spanJson: { ...entry },
  });

  store.upsertGrievance(g);
  persistence.persistGrievance(g);
  return { escalated: true, needs_human_intervention: false };
}

/**
 * Evaluates all open grievances against the unified clock (`getEffectiveNowIso()`):
 * 1. Advances SLA escalation ladder one level at a time (Ext 7).
 * 2. Sends up to 2 reminders for silent citizens (missing fields or unconfirmed resolution)
 *    and flags urgent cases for human attention — silence NEVER resolves a case (Ext 5).
 */
export function runUnifiedClockTick(store: NyayaFlowStore): {
  escalated_count: number;
  interventions_count: number;
  reminders_sent: number;
  silent_flags: number;
} {
  const nowIso = store.getEffectiveNowIso();
  const nowMs = Date.parse(nowIso);
  let escalated_count = 0;
  let interventions_count = 0;
  let reminders_sent = 0;
  let silent_flags = 0;

  persistence.runInTransaction(() => {
    for (const g of store.grievances.values()) {
      // Skip fully citizen-confirmed resolved cases
      if (g.status === 'RESOLVED' && g.citizen_confirmed_at) continue;

      // Extension 7: Missed deadline escalation (only for open / active cases)
      if (g.status !== 'RESOLVED') {
        const state = ensureEscalationState(store, g);
        const deadlineIso = state.deadline ?? g.due_at;
        const deadlineMs = Date.parse(deadlineIso);
        if (!Number.isNaN(deadlineMs) && nowMs >= deadlineMs) {
          const triggerId = `${g.id}:SLA:${state.level}:${deadlineIso}`;
          const out = escalateCaseOneLevel({
            store,
            grievance: g,
            triggerType: 'SLA_MISSED',
            triggerId,
            reason: `Missed ${state.level} deadline (${deadlineIso.slice(0, 16)}).`,
            actor: 'CONTROL_PLANE_CLOCK',
            nowIso,
          });
          if (out.escalated) {
            escalated_count += 1;
            if (out.needs_human_intervention) interventions_count += 1;
          }
        }
      }

      // Extension 5: Reminders for silent citizens (missing fields or unconfirmed resolution)
      const needsMissingReply = g.status !== 'RESOLVED' && (g.missing_fields?.length ?? 0) > 0;
      const needsConfirmReply = g.status === 'RESOLVED' && !g.citizen_confirmed_at;
      if (!needsMissingReply && !needsConfirmReply) continue;

      const kind: ReminderRecord['kind'] = needsMissingReply
        ? 'MISSING_FIELDS'
        : 'RESOLUTION_CONFIRMATION';
      const submittedMs = Date.parse(g.submitted_at);
      if (Number.isNaN(submittedMs)) continue;
      const ageHours = (nowMs - submittedMs) / (1000 * 60 * 60);
      if (!g.reminders) g.reminders = [];
      const existingForKind = g.reminders.filter((r) => r.kind === kind);

      const sendReminder = (num: 1 | 2, thresholdHours: number) => {
        if (ageHours < thresholdHours || existingForKind.some((r) => r.reminder_number === num)) {
          return false;
        }
        const rem: ReminderRecord = {
          reminder_id: `REM-${g.id}-${kind === 'MISSING_FIELDS' ? 'MISS' : 'CONF'}-${num}`,
          reminder_number: num,
          kind,
          sent_at: nowIso,
          message:
            kind === 'MISSING_FIELDS'
              ? `Reminder #${num}: Please provide missing details (${g.missing_fields!.join(', ')}) for ${g.id}. Review continues meanwhile.`
              : `Reminder #${num}: Please confirm if issue ${g.id} is resolved or dispute to reopen. Silence never counts as agreement.`,
        };
        g.reminders!.push(rem);
        store.dispatchOutbox({
          idempotencyKey: rem.reminder_id,
          grievanceId: g.id,
          grievance: g,
          channel: 'CITIZEN_NOTICE',
          recipient: `Reporter of ${g.id}`,
          payload: {
            event: 'CITIZEN_REMINDER',
            reminder_number: num,
            kind,
            grievance_id: g.id,
            message: rem.message,
          },
        });
        recordCaseEvent({
          store,
          grievance: g,
          grievanceId: g.id,
          operation: 'citizen_reminder_sent',
          actor: 'CONTROL_PLANE_CLOCK',
          agentName: 'ReminderScheduler',
          ruleId: 'RULE_SILENT_CITIZEN_REMINDER',
          reason: rem.message,
          result: `REMINDER_${num}`,
          triggerId: rem.reminder_id,
        });
        const alert = {
          alert_id: `ALT-${rem.reminder_id}`,
          grievance_id: g.id,
          alert_type: 'REMINDER_DUE' as const,
          predicted_hours: Math.round(ageHours),
          sla_hours: 48,
          evidence_summary: rem.message,
          created_at: nowIso,
        };
        store.alerts.set(alert.alert_id, alert);
        persistence.persistAlert(alert);
        reminders_sent += 1;
        return true;
      };

      const sent1 = sendReminder(1, 24);
      const sent2 = sendReminder(2, 48);

      // After 2 reminders with no reply on urgent/unconfirmed cases -> flag for human attention
      const countAfter = g.reminders.filter((r) => r.kind === kind).length;
      if (countAfter >= 2 && ageHours >= 72) {
        const flagTrigger = `${g.id}:SILENT_FLAG:${kind}`;
        if (!g.processed_triggers?.includes(flagTrigger)) {
          const isUrgent =
            g.priority_band === 'P1' ||
            g.priority_band === 'P2' ||
            g.sensitive ||
            g.urgency.toLowerCase().includes('immediate') ||
            g.urgency.toLowerCase().includes('high');
          g.needs_human_attention_reason =
            kind === 'MISSING_FIELDS'
              ? `No citizen reply after 2 reminders for missing fields (${g.missing_fields!.join(', ')}). Flagged for human follow-up; case stays open.`
              : `No citizen confirmation after 2 reminders. Silence never counts as agreement; flagged for human check.`;
          const alert = {
            alert_id: `ALT-${g.id}-SILENT-${kind}`,
            grievance_id: g.id,
            alert_type: 'SILENT_CITIZEN_FLAG' as const,
            predicted_hours: Math.round(ageHours),
            sla_hours: 72,
            evidence_summary: `${isUrgent ? '[URGENT] ' : ''}${g.needs_human_attention_reason}`,
            created_at: nowIso,
          };
          store.alerts.set(alert.alert_id, alert);
          persistence.persistAlert(alert);
          recordCaseEvent({
            store,
            grievance: g,
            grievanceId: g.id,
            operation: 'silent_citizen_flagged',
            actor: 'CONTROL_PLANE_CLOCK',
            agentName: 'ReminderScheduler',
            ruleId: 'RULE_SILENT_CITIZEN_FLAGGED',
            policyDecision: 'ASK',
            reason: alert.evidence_summary,
            result: 'FLAGGED_HUMAN_ATTENTION',
            triggerId: flagTrigger,
          });
          silent_flags += 1;
        }
      }

      if (sent1 || sent2) {
        store.upsertGrievance(g);
        persistence.persistGrievance(g);
      }
    }
  });

  return { escalated_count, interventions_count, reminders_sent, silent_flags };
}
