import { Router, type Request, type RequestHandler } from 'express';
import type { Grievance } from '../../Other_Files/shared/types.ts';
import { needsEvidenceReview } from '../../Other_Files/shared/caseProgress.ts';
import { globalStore as store } from './db/store.ts';
import { detectPromptInjection } from './security/injectionDetector.ts';
import { blockers, recurrence } from './workflow/cases.ts';
import { effective } from './workflow/policy.ts';
import { caseView } from './workflow/privacy.ts';
import { canonicalTaluka, talukaAliases } from './workflow/taluka.ts';

export interface ExtensionAction {
  action: 'answers' | 'pipe' | 'add' | 'done' | 'transfer' | 'evidence' | 'inspection' | 'escalate';
  status?: number;
  payload?: (req: Request) => Record<string, unknown>;
  result: (g: Grievance, req: Request, previous: Grievance) => unknown;
}

// Keep the extension URLs usable by older clients without maintaining a second
// task graph. All writes require the case version shown to the operator.
function taskView(g: Grievance) {
  const tasks = (g.workflow?.tasks ?? []).map(t => ({
    task_id: t.id, grievance_id: g.id, title: t.title, owner: t.owner,
    department_id: t.department,
    department_name: store.departments.get(t.department)?.department_name ?? t.department,
    status: t.status.toUpperCase().replace(' ', '_'), due_at: t.due, required: true,
    depends_on: t.depends, visited_departments: t.visited,
    transfer_history: t.transfers.map(m => ({
      from_department_id: m.from, to_department_id: m.to, reason: m.reason, transferred_at: m.at,
    })),
  }));
  const reasons = blockers(g);
  return {
    ok: true, grievance_id: g.id, case_version: g.case_version, tasks,
    can_resolve: g.status !== 'RESOLVED' && reasons.length === 0, blocking_reasons: reasons,
  };
}

export function createExtensionsRouter(
  canAccess: (req: Request, g: Grievance) => { ok: boolean },
  caseAction: (alias: ExtensionAction) => RequestHandler,
): Router {
  const router = Router();
  router.use(async (req, _res, next) => {
    if (req.method === 'GET' && /^\/(policy\/(active|schema)|grievances\/[^/]+\/tasks|intelligence\/recurring-hotspots)\/?$/i.test(req.path)) {
      await store.syncFromSharedDbIfStale();
    }
    next();
  });

  router.get('/policy/active', (_req, res) => {
    const s = store.snapshot;
    const fields = Object.values(s?.fields ?? {});
    res.json({
      active: !!s, version: s?.version ?? 1, label: s ? `V${s.version}` : 'V1 (Base Seed)',
      snapshot_hash: s?.digest, activated_at: s?.history?.at(-1)?.at,
      categories_count: store.categories.size, departments_count: store.departments.size,
      fields, fields_count: fields.length, local_rules_count: Object.keys(s?.rules ?? {}).length,
      talukas: [...new Set([...talukaAliases.map(([name]) => name), ...Object.keys(s?.rules ?? {}).map(key => key.slice(key.indexOf(':') + 1))])],
      has_evidence_mode: !!s && s.version >= 3, has_escalation_hours: !!s && s.version >= 4,
    });
  });

  router.get('/policy/schema', (req, res) => {
    const id = typeof req.query.category_id === 'string' ? req.query.category_id.trim() : '';
    const taluka = typeof req.query.taluka === 'string' ? req.query.taluka.trim() : 'Nanded';
    const s = store.snapshot;
    const version = s?.version ?? 1;
    if (!id) {
      res.json({ version, fields: Object.values(s?.fields ?? {}), required_fields: [] });
      return;
    }
    const category = store.categories.get(id);
    if (!category) {
      res.status(404).json({ error: 'Category unavailable in the active policy.' });
      return;
    }
    const rule = effective(s, category, taluka);
    res.json({
      version, category_id: id, taluka,
      department_id: rule.category.responsible_department_id,
      department_name: rule.category.responsible_department,
      sla_days: rule.category.sla_days, evidence_mode: rule.mode, escalation_hours: rule.hours,
      local_rule_applied: !!s?.rules[`${id}:${canonicalTaluka(taluka)}`],
      required_fields: rule.fields.map(f => f.field_id), fields: rule.fields, review: rule.review,
    });
  });

  router.post('/security/check-injection', (req, res) => {
    const source = req.body?.source === 'retrieved_case' ? 'retrieved_case' : 'citizen_complaint';
    res.json(detectPromptInjection(String(req.body?.text ?? ''), source));
  });

  router.post('/grievances/:id/answers', caseAction({
    action: 'answers',
    result: g => ({ grievance: g, missing_fields: g.workflow!.missing }),
  }));

  router.get('/grievances/:id/tasks', (req, res) => {
    const g = store.grievances.get(req.params.id);
    if (!g || !canAccess(req, g).ok) {
      res.status(g ? 403 : 404).json({ error: 'Case unavailable.' });
      return;
    }
    res.json(taskView(caseView(g)));
  });
  const tasks = '/officer/grievances/:id/tasks';
  router.post(`${tasks}/template/burst-pipe`, caseAction({ action: 'pipe', status: 201, result: taskView }));
  router.post(tasks, caseAction({
    action: 'add', status: 201,
    payload: ({ body }) => ({ title: body?.title, department: body?.department_id, depends: body?.depends_on }),
    result: g => {
      const view = taskView(g);
      return { ...view, task: view.tasks.at(-1) };
    },
  }));
  router.post(`${tasks}/:taskId/complete`, caseAction({
    action: 'done', payload: req => ({ id: req.params.taskId }),
    result: (g, req, previous) => {
      const view = taskView(g);
      const blocked = new Set(previous.workflow?.tasks.filter(t => t.status === 'Blocked').map(t => t.id));
      return {
        ...view, task: view.tasks.find(t => t.task_id === req.params.taskId),
        unblocked_task_ids: view.tasks.filter(t => t.status === 'READY' && blocked.has(t.task_id)).map(t => t.task_id),
      };
    },
  }));
  router.post(`${tasks}/:taskId/transfer`, caseAction({
    action: 'transfer',
    payload: req => ({ id: req.params.taskId, department: req.body?.to_department_id, reason: req.body?.reason }),
    result: (g, req) => {
      const view = taskView(g);
      const task = view.tasks.find(t => t.task_id === req.params.taskId);
      return { ...view, task, loop_detected: task?.status === 'ESCALATED' };
    },
  }));
  router.post('/officer/grievances/:id/verify-evidence', caseAction({
    action: 'evidence',
    payload: ({ body }) => ({ before: body?.before_base64, after: body?.after_base64 }),
    result: g => {
      const finding = g.workflow!.finding!;
      return {
        grievance_id: g.id, case_version: g.case_version, evidence_mode: g.workflow!.mode,
        verdict: finding.verdict, matched: finding.matched, suspicious: finding.suspicious,
        uncertain: finding.uncertain, requires_human_review: needsEvidenceReview(finding),
        request_more_evidence: !!finding.uncertain.length, ai_advisory_only: true,
      };
    },
  }));

  // The latest return is the record that owns an inspection proposal. Only
  // reports visible in this jurisdiction can support or receive a decision.
  router.get('/intelligence/recurring-hotspots', (req, res) => {
    const groups = recurrence([...store.grievances.values()].filter(g => canAccess(req, g).ok));
    const findings = groups.filter(x => x.recurring).map(x => {
      const last = x.episodes.at(-1)!;
      const g = store.grievances.get(last.id)!;
      return {
        finding_id: last.id, case_version: last.version, locality: g.locality, taluka: g.taluka,
        category_family: x.place.split(' / ').at(-1), distinct_incidents_count: x.episodes.length,
        raw_reports_count: x.reports, duplicate_reports_suppressed: x.supporting.length,
        return_count_within_window: x.episodes.length - 1, window_days: 180,
        threshold_assumption_note: 'Three incidents within 180 days, separated by recorded repairs.',
        cited_case_ids: x.episodes.map(e => e.id), incident_dates: x.episodes.map(e => e.date),
        uncertainty_statement: 'A field inspection is needed to establish the cause.',
        proposed_action: x.hypothesis, status: x.decision?.toUpperCase() ?? 'PENDING_REVIEW',
      };
    });
    res.json({
      findings, incident_clusters: groups.slice(0, 60), total_clusters: groups.length,
      total_findings: findings.length, no_auto_dispatch_note: 'Inspection proposals require officer review.',
    });
  });
  router.post('/officer/hotspots/:id/decision', caseAction({
    action: 'inspection',
    payload: ({ body }) => ({ decision: body?.decision === 'ACCEPTED' ? 'Accepted' : body?.decision === 'REJECTED' ? 'Rejected' : null }),
    result: g => ({
      finding_id: g.id, case_version: g.case_version, status: g.workflow!.inspection!.toUpperCase(),
      reviewed_by: g.workflow!.events.at(-1)?.actor, reviewed_at: g.workflow!.events.at(-1)?.at,
    }),
  }));
  router.post('/officer/grievances/:id/escalate', caseAction({
    action: 'escalate',
    result: g => ({ escalated: true, needs_human_intervention: g.workflow!.level === 'Human intervention', grievance: g }),
  }));
  return router;
}
