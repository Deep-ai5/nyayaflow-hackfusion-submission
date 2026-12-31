import crypto from 'node:crypto';
import type { Grievance, LinkedTask, TaskTransferRecord } from '../../../Other_Files/shared/types.ts';
import type { NyayaFlowStore } from '../db/store.ts';
import { persistence } from '../db/persistence.ts';
import { recordCaseEvent } from '../policy/activate.ts';

export interface CreateTaskInput {
  task_id?: string;
  department_id: string;
  title: string;
  owner?: string;
  due_at?: string;
  depends_on?: string[];
  required?: boolean;
}

/**
 * Checks whether adding a set of tasks introduces a cycle in depends_on[].
 * Returns the cycle path if detected, or null if acyclic DAG.
 */
export function detectDependencyCycle(tasks: Array<{ task_id: string; depends_on: string[] }>): string[] | null {
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];

  const dfs = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    const node = byId.get(id);
    if (node) {
      for (const dep of node.depends_on) {
        if (!byId.has(dep)) continue;
        const s = state.get(dep) ?? 0;
        if (s === 1) {
          const idx = stack.indexOf(dep);
          return [...stack.slice(idx), dep];
        }
        if (s === 0) {
          const found = dfs(dep);
          if (found) return found;
        }
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };

  for (const t of tasks) {
    if ((state.get(t.task_id) ?? 0) === 0) {
      const cycle = dfs(t.task_id);
      if (cycle) return cycle;
    }
  }
  return null;
}

function recomputeTaskReadiness(tasks: LinkedTask[]): void {
  const statusById = new Map(tasks.map((t) => [t.task_id, t.status]));
  for (const t of tasks) {
    if (t.status === 'DONE' || t.status === 'IN_PROGRESS' || t.status === 'ESCALATED') continue;
    const allDepsDone = t.depends_on.every((depId) => statusById.get(depId) === 'DONE');
    t.status = allDepsDone ? 'READY' : 'BLOCKED';
  }
}

export function createBurstPipeTemplateTasks(params: {
  store: NyayaFlowStore;
  grievance: Grievance;
  actor: string;
}): { ok: true; tasks: LinkedTask[] } | { ok: false; error: string } {
  const { store, grievance, actor } = params;
  const nowIso = store.getEffectiveNowIso();
  const baseMs = Date.parse(nowIso);
  const due = (hours: number) => new Date(baseMs + hours * 60 * 60 * 1000).toISOString();

  const waterDept = store.departments.get('D002')?.department_name ?? 'Water Supply Department';
  const elecDept = store.departments.get('D005')?.department_name ?? 'Electricity Distribution Department';
  const roadDept = store.departments.get('D001')?.department_name ?? 'Public Works Department';

  const prefix = grievance.id.replace(/[^A-Z0-9-]/gi, '');
  const waterTask: LinkedTask = {
    task_id: `TSK-${prefix}-WATER`,
    grievance_id: grievance.id,
    department_id: 'D002',
    department_name: waterDept,
    title: 'Repair burst water pipeline & stop leakage',
    owner: `${waterDept} - Duty Officer (Demo)`,
    due_at: due(24),
    depends_on: [],
    required: true,
    status: 'READY',
    transfer_history: [],
    visited_departments: ['D002'],
    last_progress_signature: 'INIT:0:READY',
    evidence_count: 0,
    created_at: nowIso,
    completed_at: null,
    escalation_reason: null,
  };

  const elecTask: LinkedTask = {
    task_id: `TSK-${prefix}-ELEC`,
    grievance_id: grievance.id,
    department_id: 'D005',
    department_name: elecDept,
    title: 'Inspect nearby streetlight & electrical safety in parallel',
    owner: `${elecDept} - Duty Officer (Demo)`,
    due_at: due(24),
    depends_on: [],
    required: true,
    status: 'READY',
    transfer_history: [],
    visited_departments: ['D005'],
    last_progress_signature: 'INIT:0:READY',
    evidence_count: 0,
    created_at: nowIso,
    completed_at: null,
    escalation_reason: null,
  };

  const roadTask: LinkedTask = {
    task_id: `TSK-${prefix}-ROAD`,
    grievance_id: grievance.id,
    department_id: 'D001',
    department_name: roadDept,
    title: 'Repair damaged road surface (waits for water pipe fix)',
    owner: `${roadDept} - Duty Officer (Demo)`,
    due_at: due(72),
    depends_on: [waterTask.task_id],
    required: true,
    status: 'BLOCKED',
    transfer_history: [],
    visited_departments: ['D001'],
    last_progress_signature: 'INIT:0:BLOCKED',
    evidence_count: 0,
    created_at: nowIso,
    completed_at: null,
    escalation_reason: null,
  };

  persistence.runInTransaction(() => {
    grievance.tasks = [waterTask, elecTask, roadTask];
    grievance.case_version += 1;
    recordCaseEvent({
      store,
      grievance,
      grievanceId: grievance.id,
      operation: 'tasks_template_created',
      actor,
      agentName: 'TaskCoordinator',
      ruleId: 'RULE_LINKED_TASKS_CREATED',
      reason: `Created 3 burst-pipe linked tasks: ${waterTask.task_id} (READY), ${elecTask.task_id} (READY, parallel), ${roadTask.task_id} (BLOCKED on ${waterTask.task_id}).`,
      result: 'TASKS_CREATED',
      spanJson: { task_ids: grievance.tasks.map((t) => t.task_id) },
    });
    store.upsertGrievance(grievance);
    persistence.persistGrievance(grievance);
  });

  return { ok: true, tasks: grievance.tasks! };
}

export function addLinkedTask(params: {
  store: NyayaFlowStore;
  grievance: Grievance;
  input: CreateTaskInput;
  actor: string;
}): { ok: true; task: LinkedTask; tasks: LinkedTask[] } | { ok: false; httpStatus: number; error: string; rule_id: string } {
  const { store, grievance, input, actor } = params;
  const dept = store.departments.get(input.department_id);
  if (!dept) {
    return {
      ok: false,
      httpStatus: 400,
      rule_id: 'RULE_TASK_UNKNOWN_DEPARTMENT',
      error: `Unknown department_id "${input.department_id}".`,
    };
  }
  const existing = grievance.tasks ?? [];
  const taskId =
    input.task_id?.trim() ||
    `TSK-${grievance.id.replace(/[^A-Z0-9-]/gi, '')}-${existing.length + 1}`;
  if (existing.some((t) => t.task_id === taskId)) {
    return {
      ok: false,
      httpStatus: 409,
      rule_id: 'RULE_TASK_DUPLICATE_ID',
      error: `Task ID "${taskId}" already exists on ${grievance.id}.`,
    };
  }

  const deps = Array.isArray(input.depends_on) ? input.depends_on.filter(Boolean) : [];
  const knownIds = new Set([...existing.map((t) => t.task_id), taskId]);
  for (const dep of deps) {
    if (!knownIds.has(dep)) {
      return {
        ok: false,
        httpStatus: 400,
        rule_id: 'RULE_TASK_UNKNOWN_DEPENDENCY',
        error: `Dependency task "${dep}" does not exist on ${grievance.id}.`,
      };
    }
  }

  const candidateDag = [
    ...existing.map((t) => ({ task_id: t.task_id, depends_on: t.depends_on })),
    { task_id: taskId, depends_on: deps },
  ];
  const cycle = detectDependencyCycle(candidateDag);
  if (cycle) {
    return {
      ok: false,
      httpStatus: 400,
      rule_id: 'RULE_TASK_CYCLE_REJECTED',
      error: `Circular dependency rejected: ${cycle.join(' -> ')}.`,
    };
  }

  const nowIso = store.getEffectiveNowIso();
  const dueAt = input.due_at || new Date(Date.parse(nowIso) + 48 * 60 * 60 * 1000).toISOString();
  const allDepsDone = deps.every((d) => existing.find((t) => t.task_id === d)?.status === 'DONE');

  const task: LinkedTask = {
    task_id: taskId,
    grievance_id: grievance.id,
    department_id: dept.department_id,
    department_name: dept.department_name,
    title: input.title.trim(),
    owner: input.owner?.trim() || `${dept.department_name} - Duty Officer (Demo)`,
    due_at: dueAt,
    depends_on: deps,
    required: input.required !== false,
    status: allDepsDone ? 'READY' : 'BLOCKED',
    transfer_history: [],
    visited_departments: [dept.department_id],
    last_progress_signature: `INIT:0:${allDepsDone ? 'READY' : 'BLOCKED'}`,
    evidence_count: 0,
    created_at: nowIso,
    completed_at: null,
    escalation_reason: null,
  };

  persistence.runInTransaction(() => {
    grievance.tasks = [...existing, task];
    recomputeTaskReadiness(grievance.tasks);
    grievance.case_version += 1;
    recordCaseEvent({
      store,
      grievance,
      grievanceId: grievance.id,
      operation: 'task_created',
      actor,
      agentName: 'TaskCoordinator',
      ruleId: 'RULE_TASK_CREATED',
      reason: `Added task ${task.task_id} (${task.department_id}, status=${task.status}, depends_on=[${deps.join(',') || 'none'}]).`,
      result: task.status,
    });
    store.upsertGrievance(grievance);
    persistence.persistGrievance(grievance);
  });

  return { ok: true, task, tasks: grievance.tasks! };
}

export function completeLinkedTask(params: {
  store: NyayaFlowStore;
  grievance: Grievance;
  taskId: string;
  actor: string;
  evidenceAdded?: boolean;
}): { ok: true; task: LinkedTask; unblocked_task_ids: string[] } | { ok: false; httpStatus: number; error: string; rule_id: string } {
  const { store, grievance, taskId, actor, evidenceAdded } = params;
  const tasks = grievance.tasks ?? [];
  const task = tasks.find((t) => t.task_id === taskId);
  if (!task) {
    return { ok: false, httpStatus: 404, rule_id: 'RULE_TASK_NOT_FOUND', error: `Task "${taskId}" not found.` };
  }
  if (task.status === 'BLOCKED') {
    const pendingDeps = task.depends_on.filter((d) => tasks.find((t) => t.task_id === d)?.status !== 'DONE');
    return {
      ok: false,
      httpStatus: 409,
      rule_id: 'RULE_TASK_BLOCKED_BY_DEPENDENCY',
      error: `Task ${task.task_id} is BLOCKED waiting for: ${pendingDeps.join(', ')}.`,
    };
  }

  const prevBlocked = new Set(tasks.filter((t) => t.status === 'BLOCKED').map((t) => t.task_id));
  const nowIso = store.getEffectiveNowIso();
  const unblocked: string[] = [];

  persistence.runInTransaction(() => {
    task.status = 'DONE';
    task.completed_at = nowIso;
    if (evidenceAdded) task.evidence_count += 1;
    task.last_progress_signature = `DONE:${task.evidence_count}:DONE`;

    recomputeTaskReadiness(tasks);
    for (const t of tasks) {
      if (prevBlocked.has(t.task_id) && t.status === 'READY') {
        unblocked.push(t.task_id);
      }
    }
    grievance.case_version += 1;
    recordCaseEvent({
      store,
      grievance,
      grievanceId: grievance.id,
      operation: 'task_completed',
      actor,
      agentName: 'TaskCoordinator',
      ruleId: 'RULE_TASK_COMPLETED',
      reason: `Task ${task.task_id} (${task.department_id}) marked DONE.${unblocked.length ? ` Unblocked: ${unblocked.join(', ')}.` : ''}`,
      result: 'DONE',
      spanJson: { task_id: task.task_id, unblocked_task_ids: unblocked },
    });
    store.upsertGrievance(grievance);
    persistence.persistGrievance(grievance);
  });

  return { ok: true, task, unblocked_task_ids: unblocked };
}

/**
 * Transfers a linked task to another department.
 * Requires a non-empty reason. Detects A -> B -> A no-progress ping-pong loops
 * (a newly worded excuse is NOT progress — only status change, new evidence, or completed work counts).
 * Stops transfers, assigns a Senior Officer, records full transfer history, and raises alert.
 */
export function transferLinkedTask(params: {
  store: NyayaFlowStore;
  grievance: Grievance;
  taskId: string;
  toDepartmentId: string;
  reason: string;
  actor: string;
  statusChanged?: boolean;
  evidenceAdded?: boolean;
}):
  | { ok: true; task: LinkedTask; loop_detected: boolean }
  | { ok: false; httpStatus: number; error: string; rule_id: string } {
  const { store, grievance, taskId, toDepartmentId, reason, actor, statusChanged, evidenceAdded } = params;
  const trimmedReason = String(reason ?? '').trim();
  if (!trimmedReason || trimmedReason.length < 3) {
    return {
      ok: false,
      httpStatus: 400,
      rule_id: 'RULE_TASK_TRANSFER_REASON_REQUIRED',
      error: 'A transfer reason is required before handing off a task.',
    };
  }

  const tasks = grievance.tasks ?? [];
  const task = tasks.find((t) => t.task_id === taskId);
  if (!task) {
    return { ok: false, httpStatus: 404, rule_id: 'RULE_TASK_NOT_FOUND', error: `Task "${taskId}" not found.` };
  }
  const toDept = store.departments.get(toDepartmentId);
  if (!toDept) {
    return { ok: false, httpStatus: 400, rule_id: 'RULE_TASK_UNKNOWN_DEPARTMENT', error: `Unknown target department "${toDepartmentId}".` };
  }
  if (task.department_id === toDepartmentId) {
    return { ok: false, httpStatus: 400, rule_id: 'RULE_TASK_SAME_DEPARTMENT', error: `Task ${task.task_id} is already assigned to ${toDepartmentId}.` };
  }
  if (task.status === 'ESCALATED') {
    return {
      ok: false,
      httpStatus: 409,
      rule_id: 'RULE_TASK_TRANSFERS_FROZEN_LOOP',
      error: `Transfers stopped for ${task.task_id}: task is escalated to ${task.owner} after hand-off loop detection.`,
    };
  }

  const nowIso = store.getEffectiveNowIso();
  const prevEvidenceCount = task.evidence_count;
  if (evidenceAdded) task.evidence_count += 1;

  // Progress requires real evidence, status progression, or completed work — NOT reworded excuses
  const hadProgress = Boolean(
    evidenceAdded ||
      task.evidence_count > prevEvidenceCount ||
      statusChanged
  );

  const returningToVisitedDept = task.visited_departments.includes(toDepartmentId);
  const loopDetected = returningToVisitedDept && !hadProgress;

  const transfer: TaskTransferRecord = {
    transfer_id: `TRF-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    from_department_id: task.department_id,
    to_department_id: toDepartmentId,
    reason: trimmedReason,
    transferred_by: actor,
    transferred_at: nowIso,
    had_progress: hadProgress,
    loop_detected: loopDetected,
  };

  persistence.runInTransaction(() => {
    task.transfer_history.push(transfer);
    if (!task.visited_departments.includes(toDepartmentId)) {
      task.visited_departments.push(toDepartmentId);
    }

    if (loopDetected) {
      const seniorOwner = 'District Coordination Cell - Senior Officer';
      task.status = 'ESCALATED';
      task.owner = seniorOwner;
      task.escalation_reason = `Hand-off loop detected (${task.transfer_history.map((h) => h.from_department_id).concat(toDepartmentId).join(' -> ')}) with no progress. Transfers frozen and escalated to Senior Officer.`;

      const alert = {
        alert_id: `ALT-${grievance.id}-LOOP-${task.task_id}`,
        grievance_id: grievance.id,
        alert_type: 'HANDOFF_LOOP' as const,
        predicted_hours: 0,
        sla_hours: 0,
        evidence_summary: task.escalation_reason,
        created_at: nowIso,
      };
      store.alerts.set(alert.alert_id, alert);
      persistence.persistAlert(alert);

      store.dispatchOutbox({
        idempotencyKey: `${grievance.id}-HANDOFF-LOOP-${task.task_id}`,
        grievanceId: grievance.id,
        grievance,
        channel: 'WORKFLOW_ALERT',
        recipient: seniorOwner,
        payload: {
          event: 'HANDOFF_LOOP_ESCALATED',
          grievance_id: grievance.id,
          task_id: task.task_id,
          assigned_owner: seniorOwner,
          transfer_history: task.transfer_history,
          reason: task.escalation_reason,
        },
      });

      recordCaseEvent({
        store,
        grievance,
        grievanceId: grievance.id,
        operation: 'task_handoff_loop_escalated',
        actor,
        agentName: 'LoopBreaker',
        ruleId: 'RULE_HANDOFF_LOOP_STOPPED',
        policyDecision: 'ASK',
        reason: task.escalation_reason,
        result: 'ESCALATED_TO_SENIOR',
        spanJson: { task_id: task.task_id, transfer_history: task.transfer_history },
      });
    } else {
      const fromDept = task.department_id;
      task.department_id = toDept.department_id;
      task.department_name = toDept.department_name;
      task.owner = `${toDept.department_name} - Duty Officer (Demo)`;
      if (hadProgress) {
        task.last_progress_signature = `PROGRESS:${task.evidence_count}:${task.status}`;
      }
      recordCaseEvent({
        store,
        grievance,
        grievanceId: grievance.id,
        operation: 'task_transferred',
        actor,
        agentName: 'TaskCoordinator',
        ruleId: 'RULE_TASK_TRANSFERRED',
        reason: `Task ${task.task_id} transferred ${fromDept} -> ${toDept.department_id} (${hadProgress ? 'with progress' : 'initial hand-off'}). Reason: ${trimmedReason}`,
        result: 'TRANSFERRED',
        spanJson: { task_id: task.task_id, from_department_id: fromDept, to_department_id: toDept.department_id, had_progress: hadProgress },
      });
    }

    grievance.case_version += 1;
    store.upsertGrievance(grievance);
    persistence.persistGrievance(grievance);
  });

  return { ok: true, task, loop_detected: loopDetected };
}
