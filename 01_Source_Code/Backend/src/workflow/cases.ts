import type { ApprovalRequest, Grievance } from '../../../Other_Files/shared/types';
import { computeApprovalPayloadHash } from '../controlPlane/approvalGate.ts';
import { evaluatePolicy } from '../controlPlane/policyEngine.ts';
import type { Snapshot, Workflow, Task } from '../../../Other_Files/shared/workflow';
import { completionBlockers, exampleCase, needsApproval } from '../../../Other_Files/shared/caseProgress.ts';
import type { NyayaFlowStore } from '../db/store';
import { persistence } from '../db/persistence.ts';
import { effective } from './policy.ts';
import { localOnlyCase } from './privacy.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';
import { evaluateProactiveSlaRisk } from '../agents/incidentAndSla.ts';

const plus = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3600000).toISOString();
export function workflow(g: Grievance): Workflow {
  return (g.workflow ??= {
    version: 1,
    answers: {},
    missing: [],
    mode: 'original',
    hours: [24, 12],
    review: g.sensitive || g.identity_hiding,
    level: 'Duty',
    owner: `${g.department_id} · Duty officer`,
    deadline: g.due_at,
    tasks: [],
    events: [],
    reminders: 0,
    assignment: 1,
  });
}
type Lifecycle = Workflow['events'][number]['lifecycle'];
export function event(g: Grievance, at: string, actor: string, reason: string, lifecycle?: Lifecycle) {
  const w = workflow(g);
  w.events.push({ at, actor, reason, owner: w.owner, deadline: w.deadline, version: w.version,
    ...(lifecycle ? { lifecycle } : {}),
  });
}
export { needsApproval };

// Stage replacement requests in the same transaction as the new case version.
// Publish only after that transaction succeeds.
export function stageApproval(store: NyayaFlowStore, g: Grievance, at: string) {
  const w = workflow(g);
  if (!needsApproval(g) || g.status === 'RESOLVED') return;
  const old = w.approvalId
    ? store.approvals.get(w.approvalId)
    : [...store.approvals.values()].find((a) => a.grievance_id === g.id && a.status === 'PENDING');
  const policy_version =
    w.version > 1 ? w.version : (store.categories.get(g.category_id ?? '')?.policy_version ?? 1);
  if (
    old?.status === 'PENDING' &&
    old.case_version === g.case_version &&
    old.policy_version === policy_version &&
    old.expires_at > at
  )
    return;
  const expired = old?.status === 'PENDING' ? { ...old, status: 'EXPIRED' as const } : undefined;
  if (expired) persistence.persistApproval(expired);
  const proposal = {
    grievance_id: g.id,
    proposed_action: 'assign_department_and_dispatch',
    case_version: g.case_version,
    policy_version,
    action_payload: {
      grievance_id: g.id,
      department_id: g.department_id,
      department_name: g.department_name,
      category_id: g.category_id,
      priority_band: g.priority_band,
    },
  };
  const next: ApprovalRequest = {
    ...proposal,
    approval_id: store.nextApprovalId(),
    payload_hash: computeApprovalPayloadHash(proposal),
    rule_id: g.policy_rule_id,
    status: 'PENDING',
    approver_id: null,
    approver_role: null,
    created_at: at,
    expires_at: plus(at, 48),
    consumed_at: null,
  };
  w.approvalId = next.approval_id;
  persistence.persistApproval(next);
  return () => {
    if (expired) store.approvals.set(expired.approval_id, expired);
    store.approvals.set(next.approval_id, next);
  };
}
export function applyPolicy(
  g: Grievance,
  s: Snapshot | undefined,
  at: string,
  answers: Record<string, unknown> = {},
) {
  const w = workflow(g),
    c = s?.categories.find((c) => c.category_id === g.category_id);
  if (!c) {
    if (s && g.category_id) throw Error(`Open category ${g.category_id} missing from snapshot`);
    return;
  }
  const e = effective(s, c, g.taluka, { landmark: g.landmark, ...w.answers, ...answers });
  const previous = `${g.department_id} · ${g.due_at.slice(0, 10)}`;
  const manualDept =
    w.manualDepartment && s?.departments.find((d) => d.department_id === w.manualDepartment);
  if (!manualDept) delete w.manualDepartment;
  const nextDeptId = manualDept ? manualDept.department_id : e.category.responsible_department_id;
  const nextDeptName = manualDept ? manualDept.department_name : e.category.responsible_department;
  if (g.department_id !== nextDeptId) w.assignment++;
  g.department_id = nextDeptId;
  g.department_name = nextDeptName;
  g.due_at = plus(g.submitted_at, 24 * e.category.sla_days);
  g.sensitive ||= c.sensitive;
  g.identity_hiding ||= c.identity_hiding;
  if (w.level === 'Duty') w.deadline = g.due_at;
  w.owner = `${g.department_id} · ${w.level === 'Duty' ? 'Duty officer' : w.level}`;
  const migrated = w.version !== s!.version;
  if (migrated) {
    w.confirmation = false;
    delete w.proof;
    delete w.note;
    delete w.approvedAssignment;
    g.category_name = c.category;
    g.subcategory_name = c.subcategory;
  }
  w.version = s!.version;
  w.hours = e.hours;
  w.mode = e.mode;
  w.review = e.review || g.sensitive || g.identity_hiding;
  w.answers = { ...w.answers, ...e.valid };
  const newQuestions = e.missing.some((field) => !w.missing.includes(field));
  w.missing = e.missing;
  if (migrated && e.missing.length && g.status !== 'SUBMITTED' && g.policy_decision === 'ALLOW') {
    g.policy_decision = 'ASK';
    g.policy_rule_id = 'RULE_REQUIRED_DETAILS';
    if (g.status !== 'REOPENED_DISPUTE') g.status = 'PENDING_HUMAN_REVIEW';
  }
  if (e.missing.length) {
    if (newQuestions) {
      w.waitingSince = at;
      w.reminders = 0;
      w.attention = w.level === 'Human intervention';
    }
    w.waitingSince ??= at;
  } else if (!w.confirmation) {
    delete w.waitingSince;
    w.reminders = 0;
    w.attention = w.level === 'Human intervention';
  }
  if (w.review && migrated && g.status !== 'SUBMITTED') {
    if (g.status !== 'REOPENED_DISPUTE') g.status = 'PENDING_HUMAN_REVIEW';
    g.policy_decision = 'MANUAL_ONLY';
  }
  event(
    g,
    at,
    'Policy',
    `${previous} → ${g.department_id} · ${g.due_at.slice(0, 10)}${w.review ? ' · human review' : ''}${w.missing.length ? ` · awaiting ${w.missing.join(', ')}` : ''}`,
  );
}
export function orderKey(g: Grievance) {
  return `${g.id}-WORK-ORDER${(g.workflow?.assignment ?? 1) > 1 ? `-${g.workflow!.assignment}` : ''}`;
}

// An officer can take responsibility without dispatching. Only replace a documented
// order, and apply the same eligibility checks during policy activation.
export function stageReassignment(store: NyayaFlowStore, previous: Grievance, g: Grievance, policy = store.snapshot) {
  const w = workflow(g);
  delete w.approvedAssignment;
  const prior = store.outboxByKey.get(orderKey(previous));
  const department = policy
    ? policy.departments.find((d) => d.department_id === g.department_id)
    : store.departments.get(g.department_id!);
  const category = policy
    ? policy.categories.find((c) => c.category_id === g.category_id)
    : store.categories.get(g.category_id ?? '');
  const gate = evaluatePolicy({
    operation: 'create_work_order', actor: 'AI_SYSTEM', category: category ?? null,
    confidence: g.confidence, autonomyMode: store.autonomyMode,
    usedDeterministicFallback: g.used_deterministic_fallback,
    deciderEscalated: g.decider_result?.escalate_to_human,
  });
  if (
    prior && prior.delivery_status !== 'BLOCKED_REAL_CONTACT' && department && !department.is_real_contact &&
    g.policy_decision === 'ALLOW' && gate.decision === 'ALLOW' && !w.review && !w.missing.length &&
    !g.sensitive && !g.identity_hiding && !g.is_danger_case
  ) {
    store.dispatchOutbox({
      grievanceId: g.id, grievance: g, idempotencyKey: orderKey(g), channel: 'WORK_ORDER',
      department, recipient: department.department_name,
      payload: { grievance_id: g.id, event: 'Reassigned work order', department_id: g.department_id },
    });
    if (g.status !== 'REOPENED_DISPUTE') g.status = 'WORK_ORDER_DISPATCHED';
    return;
  }
  if (g.policy_decision === 'ALLOW') {
    g.policy_decision = 'ASK';
    g.policy_rule_id = gate.decision === 'ALLOW' ? 'RULE_REASSIGNMENT_REVIEW' : gate.rule_id;
  }
  if (g.status !== 'REOPENED_DISPUTE') g.status = 'PENDING_HUMAN_REVIEW';
}

export function notify(store: NyayaFlowStore, g: Grievance, key: string, recipient: string, reason: string) {
  if (store.autonomyMode === 'READ_ONLY') return;
  store.dispatchOutbox({
    grievanceId: g.id,
    grievance: g,
    channel: recipient === 'Citizen' ? 'CITIZEN_NOTICE' : 'WORKFLOW_ALERT',
    idempotencyKey: key,
    recipient,
    payload: { grievance_id: g.id, event: reason, department_id: g.department_id },
  });
}

// The case thread is authoritative. For a Telegram ticket, also queue a single
// private update in the transaction that commits the corresponding case change.
export function stageTelegramUpdate(store: NyayaFlowStore, g: Grievance, reason: string, key = `v${g.case_version}`) {
  if (!/^TG-[1-9]\d*$/.test(g.citizen_session_id) || exampleCase(g) || localOnlyCase(g)) return;
  notify(store, g, `${g.id}:telegram:${key}`, 'Citizen', reason);
}

export function blockers(g: Grievance) {
  return completionBlockers(g);
}
export function escalate(g: Grievance, at: string, reason: string, deadlineBase = at, lifecycle?: Lifecycle) {
  const w = workflow(g),
    old = w.level;
  if (old === 'Human intervention') {
    w.attention = true;
    event(g, at, 'Accountability', `${reason} · human intervention remains required`, lifecycle);
    return;
  }
  const index = old === 'Duty' ? 0 : 1;
  w.level = old === 'Duty' ? 'Supervisor' : old === 'Supervisor' ? 'Senior' : 'Human intervention';
  w.owner = `${g.department_id} · ${w.level}`;
  if (w.level === 'Human intervention') w.attention = true;
  else w.deadline = plus(deadlineBase, w.hours[index]);
  event(g, at, 'Accountability', `${reason} · ${old} → ${w.level}`, lifecycle);
}
// Check conditional time-to-repair as the queue ages, even with no new reports.
// Persist transitions only; a running worker should not repeat alerts every minute.
export function refreshRisk(store: NyayaFlowStore, now = store.getEffectiveNowIso()) {
  const active = new Set<string>();
  for (const g of store.grievances.values()) {
    if(g.status==='RESOLVED'||g.status==='DRAFT')continue;
    const alert=evaluateProactiveSlaRisk({grievance:g,category:store.categories.get(g.category_id??''),
      effectiveNowIso:now,
      historicalDurations:store.getHistoricalDurations(g.category_id)});
    if(!alert)continue;
    active.add(alert.alert_id);
    const prior=store.alerts.get(alert.alert_id);
    if (prior?.sla_hours === alert.sla_hours && prior.predicted_hours === alert.predicted_hours) continue;
    persistence.expectVersion(g);
    persistence.persistAlert(alert);
    if (alert.alert_type === 'PROACTIVE_SLA_RISK') {
      const windowHours = (Date.parse(g.due_at) - Date.parse(g.submitted_at)) / 3600000;
      const reason = alert.predicted_hours > windowHours ? 'Predicted SLA risk' : 'At least 75% of the SLA window has elapsed';
      notify(store, g, `${g.id}-SLA-ESCALATION-${alert.alert_type}`, g.workflow?.owner ?? 'Duty officer', reason);
    }
    persistence.afterCommit(()=>{
      store.alerts.set(alert.alert_id,alert);
      store.markMutated('grievance_updated',{grievance_id:g.id});
    });
  }
  const stale=[...store.alerts.keys()].filter(id=>!active.has(id));
  persistence.afterCommit(()=>{for(const id of stale)store.alerts.delete(id)});
}

export function tick(store: NyayaFlowStore, now = store.getEffectiveNowIso()) {
  const summary = sweepTimers(store, now);
  return summary.escalated_count + summary.interventions_count;
}

export function sweepTimers(store: NyayaFlowStore, now = store.getEffectiveNowIso()) {
  const summary = { escalated_count: 0, interventions_count: 0, reminders_sent: 0, silent_flags: 0 };
  for (const original of store.grievances.values()) {
    if (original.status === 'RESOLVED' || original.status === 'DRAFT') continue;
    const state = original.workflow;
    if (
      state?.events.length &&
      (state.level === 'Human intervention' || state.deadline > now) &&
      !state.waitingSince &&
      (!state.approvalId ||
        !needsApproval(original) ||
        (store.approvals.get(state.approvalId)?.expires_at ?? '') > now)
    )
      continue;
    const g = structuredClone(original);
    const w = workflow(g),
      start = w.events.length;
    if (!start) event(g, g.submitted_at, 'Intake', 'Original assignment');
    // A delayed sweep records the actual observation time, but downtime must
    // not buy a new deadline. The three-level ladder bounds this loop.
    while (w.level !== 'Human intervention' && Date.parse(now) >= Date.parse(w.deadline)) {
      const key = `${g.id}:miss:${w.level}:${w.deadline}`;
      if (w.level === 'Senior') summary.interventions_count++;
      else summary.escalated_count++;
      escalate(g, now, `Missed ${w.deadline}`, w.deadline);
      notify(store, g, key, w.owner, 'Deadline missed');
    }
    if (w.waitingSince) {
      const age = (Date.parse(now) - Date.parse(w.waitingSince)) / 3600000;
      if (w.reminders < 2 && age >= 24 * (w.reminders + 1)) {
        w.reminders = Math.min(2, Math.floor(age / 24));
        notify(store, g, `${g.id}:reminder:${w.waitingSince}:${w.reminders}`, 'Citizen', 'Reply requested');
        event(g, now, 'System', 'Reminder posted · awaiting reply');
        summary.reminders_sent++;
      }
      if (!w.attention && (age >= 72 || ['P1', 'P2'].includes(g.priority_band))) {
        w.attention = true;
        event(g, now, 'System', 'Human attention requested');
        notify(store, g, `${g.id}:attention:${w.waitingSince}`, w.owner, 'Citizen has not replied');
        summary.silent_flags++;
      }
    }
    if (
      w.approvalId &&
      store.approvals.get(w.approvalId)?.status === 'PENDING' &&
      store.approvals.get(w.approvalId)!.expires_at <= now
    )
      event(g, now, 'System', 'Approval expired · fresh review requested');
    if (w.events.length > start) {
      persistence.expectVersion(original);
      g.case_version++;
      const publish = stageApproval(store, g, now);
      persistence.persistGrievance(g);
      persistence.afterCommit(() => {
        publish?.();
        store.upsertGrievance(g);
        store.markMutated('grievance_updated', { grievance_id: g.id });
      });
    }
  }
  return summary;
}

// New tasks may reference existing tasks only. Immutable dependency edges keep the graph acyclic.
export function addTask(g: Grievance, title: string, department: string, depends: string[], at: string) {
  const w = workflow(g);
  if (
    !title?.trim() ||
    !department ||
    !Array.isArray(depends) ||
    depends.some((id) => !w.tasks.some((t) => t.id === id)) ||
    w.tasks.length >= 50
  )
    throw Error('Check title, department and dependencies');
  const id = `T${w.tasks.length + 1}`;
  const blocked = w.tasks.some((t) => depends.includes(t.id) && t.status !== 'Done');
  w.tasks.push({
    id,
    title: redactPiiText(title.slice(0, 100)),
    department,
    owner: `${department} · Duty officer`,
    due: w.deadline,
    depends,
    status: blocked ? 'Blocked' : 'Ready',
    transfers: [],
    visited: [department],
  });
  event(
    g,
    at,
    'Officer',
    `${id} assigned to ${department}${blocked ? ' · waiting for ' + depends.join(', ') : ''}`,
  );
}
export function changeTask(g: Grievance, t: Task, at: string, department?: string, reason?: string) {
  const w = workflow(g);
  if (!t || t.status === 'Done' || t.status === 'Blocked') throw Error('Task unavailable');
  if (department) {
    if (t.status === 'Escalated' || department === t.department || !reason?.trim())
      throw Error('Transfer requires an available task, new department and reason');
    t.transfers.push({ from: t.department, to: department, reason: redactPiiText(reason.slice(0, 250)), at });
    if (t.visited.includes(department)) {
      t.status = 'Escalated';
      t.owner = `${t.department} · Senior officer`;
      event(g, at, 'Officer', `${t.id} · ${[...t.visited, department].join(' → ')} stopped · ${t.owner}`);
      return;
    }
    t.visited.push(department);
    t.department = department;
    t.owner = `${department} · Duty officer`;
    event(g, at, 'Officer', `${t.id} transferred to ${department}`);
    return;
  }
  t.status = 'Done';
  event(g, at, 'Officer', `${t.id} completed`);
  for (const task of w.tasks)
    if (
      task.status === 'Blocked' &&
      task.depends.every((id) => w.tasks.some((d) => d.id === id && d.status === 'Done'))
    ) {
      task.status = 'Ready';
      event(g, at, 'System', `${task.id} ready · dependencies completed`);
    }
}

export { recurrence } from './recurrence.ts';
