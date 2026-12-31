import type { Request, Response, Router } from 'express';
import type { Grievance, EvidencePhotoRecord } from '../../../Other_Files/shared/types';
import { needsEvidenceReview } from '../../../Other_Files/shared/caseProgress.ts';
import { globalStore as store } from '../db/store.ts';
import { persistence } from '../db/persistence.ts';
import { authRequired, isStaffRole } from '../security/auth.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';
import { effective, presetSnapshot, snapshot } from './policy.ts';
import type { ExtensionAction } from '../extensionsRouter.ts';
import {
  applyPolicy,
  addTask,
  blockers,
  changeTask,
  escalate,
  event,
  notify,
  stageTelegramUpdate,
  stageReassignment,
  recurrence,
  workflow,
  tick,
  refreshRisk,
  stageApproval,
  needsApproval,
} from './cases.ts';
import { computePriority } from '../controlPlane/priorityEngine.ts';
import { comparePhotos, photoArchive, sanitizeCompletionProof } from './evidence.ts';
import { resolveNandedTalukaFromGps } from '../llm/dualEngineRouter.ts';
import { caseView, localOnlyCase, protectedCase } from './privacy.ts';
import { syncGrievanceGraph } from '../agents/pipeline.ts';

// Both the saved finding and the read-only advisory use the same baseline,
// local metadata checks and permission-filtered evidence archive.
export async function compareCasePhotos(
  g: Grievance, before: unknown, after: unknown, canRead: (v: Grievance) => boolean,
) {
  if (typeof after !== 'string' || !after ||
      !(typeof before === 'string' || (before === undefined && g.evidence_photo_meta && !protectedCase(g)))) {
    throw Error('Add both photographs');
  }
  const source = store.evidencePhotos.get(g.id) ?? (g.evidence_photo_meta
    ? await persistence.fetchRecordById<EvidencePhotoRecord>(`EVIDENCE:${g.id}`) : null);
  if (g.evidence_photo_meta && !source) throw Error('Complaint photo unavailable. Retry the comparison.');
  return comparePhotos(
    before, after, photoArchive(g, store.grievances.values(), canRead),
    g.submitted_at, store.getEffectiveNowIso(), source?.clean_base64,
    { taluka: g.taluka, resolve: resolveNandedTalukaFromGps },
  ).catch(() => { throw Error('Use readable photographs within the image size limit.'); });
}

function handler(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) =>
    void (async () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        await store.syncFromSharedDbIfStale(0, true);
      }
      await fn(req, res);
    })().catch((e) => {
      const message = e instanceof Error ? e.message : '';
      if (/^(Concurrent case update|Open cases changed|Policy (already )?changed)/.test(message)) {
        res.status(409).json({error:'Record changed. Refresh and retry.'});
      } else if (e?.code || /(?:database|postgres|sqlite|pool|connection|persistence)/i.test(message)) {
        res.status(503).json({error:'Could not save changes. Refresh and retry.'});
      } else {
        res.status(422).json({ error: e instanceof TypeError || !message ? 'Invalid request' : message });
      }
    });
}
let activating = false;
export type SendCachedJsonFn = (
  req: Request,
  res: Response,
  cacheKey: string,
  version: number | string,
  buildPayload: () => unknown
) => void;

export function mountWorkflow(
  router: Router,
  canAccess: (req: Request, g: Grievance) => { ok: boolean },
  sendCachedJson?: SendCachedJsonFn
) {
  router.get(
    '/policy/effective',
    handler(async (req, res) => {
      const c = store.categories.get(String(req.query.category));
      if (!c) {
        res.status(404).json({ error: 'Category unavailable' });
        return;
      }
      res.json({
        ...effective(store.snapshot, c, String(req.query.taluka)),
        version: store.snapshot?.version ?? 1,
      });
    }),
  );
  router.get(
    '/admin/policy',
    handler(async (_req, res) => {
      res.json({
        version: store.snapshot?.version ?? 1,
        digest: store.snapshot?.digest,
        history: store.snapshot?.history ?? [],
        categories: store.categories.size,
        departments: store.departments.size,
      });
    }),
  );
  router.post(
    '/admin/policy/:operation',
    handler(async (req, res) => {
      if (authRequired() && req.nyayaPrincipal?.role !== 'ADMIN') {
        res.sendStatus(403);
        return;
      }
      const { files, preset, digest, version: requestedVersion } = req.body ?? {};
      if (req.params.operation === 'activate' && store.autonomyMode === 'READ_ONLY') {
        res.status(403).json({ error: 'Policy activation is disabled in read-only mode.' });
        return;
      }
      if (preset !== undefined && files !== undefined) throw Error('Choose a preset or upload files');
      const s = preset === undefined ? snapshot(requestedVersion, files) : await presetSnapshot(preset);
      const { version } = s;
      if (requestedVersion !== undefined && requestedVersion !== version) throw Error('Preset version mismatch');
      const current = store.snapshot?.version ?? 1;
      if (s.digest === store.snapshot?.digest && version === current) {
        res.json({ version, noChange: true, orders: 0, changes: [] });
        return;
      }
      if (version !== current + 1) throw Error(`Expected V${current + 1}. Active policy: V${current}`);
      const now = store.getEffectiveNowIso();
      const changes = [];
      const staged: Grievance[] = [];
      for (const old of store.grievances.values()) {
        if (old.status === 'RESOLVED' || old.status === 'DRAFT' || !old.category_id) continue;
        const g = structuredClone(old);
        applyPolicy(g, s, now);
        g.case_version++;
        const w = workflow(g);
        changes.push({
          id: g.id,
          from: old.department_id,
          to: g.department_id,
          before: old.due_at,
          due: g.due_at,
          overdue: g.due_at <= now,
          review: w.review,
          missing: w.missing,
        });
        staged.push(g);
      }
      const preview = {
        version,
        digest: s.digest,
        categories: s.categories.length,
        departments: s.departments.length,
        fields: Object.keys(s.fields).length,
        rules: Object.keys(s.rules).length,
        changes,
      };
      if (req.params.operation === 'preview') {
        res.json(preview);
        return;
      }
      if (req.params.operation !== 'activate' || digest !== s.digest || activating)
        throw Error('Preview this exact update before activating');
      if (persistence.isSharedDbEnabled && !persistence.postgresPoolEnabled)
        throw Error('Use a PostgreSQL connection for atomic policy updates');
      activating = true;
      s.history = [
        ...(store.snapshot?.history ?? []),
        { version, digest: s.digest, at: now, cases: changes.length },
      ];
      try {
        const publish: (() => void)[] = [];
        await persistence.runInTransactionAsync(() => {
          persistence.persistSnapshot(s);
          for (const g of staged) {
            const previous = store.grievances.get(g.id)!;
            persistence.expectVersion({id:g.id,case_version:g.case_version-1});
            if (previous.department_id !== g.department_id) {
              event(g, now, 'Policy', `Assignment ${previous.department_id} superseded`);
              stageReassignment(store, previous, g, s);
            }
            const approval = stageApproval(store, g, now);
            if (approval) publish.push(approval);
            persistence.persistGrievance(g);
          }
        });
        publish.forEach((fn) => fn());
        store.installSnapshot(s, true);
        for (const g of staged) store.upsertGrievance(g);
        // Activation already committed. Report a delayed timer sweep separately.
        try {
          await persistence.runInTransactionAsync(() => {tick(store, now);refreshRisk(store, now)});
        } catch {
          console.warn('Policy active; scheduled sweep will retry pending timers.');
          res.json({...preview,active:true,timersPending:true});
          return;
        }
        res.json({ ...preview, active: true });
      } finally {
        activating = false;
      }
    }),
  );
  router.get(
    '/officer/recurrence',
    handler(async (req, res) => {
      const compute = () => recurrence([...store.grievances.values()].filter(g => canAccess(req, g).ok));
      if (!sendCachedJson) {
        res.json(compute());
        return;
      }
      const p = req.nyayaPrincipal;
      const scope = !authRequired()
        ? 'open'
        : isStaffRole(p?.role)
        ? `staff:${p!.role}:${p?.talukaId ?? 'ALL'}`
        : `cit:${p?.userId ?? 'anon'}`;
      sendCachedJson(req, res, `recurrence:${scope}`, store.grievancesVersion, compute);
    }),
  );
  // Extension URLs only adapt field names. Run the same authorization, version
  // check, audit and transaction for every way of editing a case.
  const caseAction = (alias?: ExtensionAction) =>
    handler(async (req, res) => {
      const original = store.grievances.get(req.params.id),
        action = alias?.action ?? req.params.action,
        b = alias?.payload ? { ...alias.payload(req), version: req.body?.version } : req.body ?? {};
      if (!original) {
        res.status(404).json({ error: 'Case unavailable.' });
        return;
      }
      const p = req.nyayaPrincipal;
      if (!canAccess(req, original).ok || (authRequired() && action !== 'answers' && !isStaffRole(p?.role))) {
        res.status(403).json({ error: 'You do not have access to this case action.' });
        return;
      }
      if (store.autonomyMode === 'READ_ONLY' && action !== 'answers') {
        res.status(403).json({ error: 'The officer desk is in read-only mode.' });
        return;
      }
      if (activating || original.case_version !== b.version) {
        res.status(409).json({ error: 'Case changed. Refresh before continuing.' });
        return;
      }
      const g = structuredClone(original),
        w = workflow(g),
        now = store.getEffectiveNowIso(),
        actor = p?.userId ?? 'Demo officer';
      if (g.status === 'RESOLVED' && action !== 'inspection')
        throw Error('Reopen this case before making changes');
      if (g.status === 'DRAFT') throw Error('Submit this report before starting work');
      const department = (id: string) => {
        if (!store.departments.has(id)) throw Error('Choose a department');
        return id;
      };
      let alert = '';
      let classificationAudit: Parameters<typeof store.appendAuditLog>[0] | undefined;
      let workflowAudit: Parameters<typeof store.appendAuditLog>[0] | undefined;
      if (!g.category_id && !['classify', 'answers', 'inspection'].includes(action)) {
        throw Error('Classify this case before starting work, adding tasks, or uploading evidence.');
      }
      switch (action) {
        case 'classify': {
          const master = store.categories.get(b.category);
          const isLegacyUnclassified = !g.category_id && (
            g.status !== 'PENDING_HUMAN_REVIEW' || w.tasks.length > 0 || !!w.finding || !!w.confirmation
          );
          if (
            !master ||
            g.category_id === b.category ||
            !b.reason?.trim() ||
            g.incident_id ||
            (g.category_id &&
              (g.status !== 'PENDING_HUMAN_REVIEW' ||
                !needsApproval(g) ||
                w.tasks.length ||
                w.finding ||
                w.confirmation))
          )
            throw Error(
              'Choose a different category and give a reason before assignment. Unlink any incident first.',
            );
          const c = effective(store.snapshot, master, g.taluka).category;
          const previous = g.category_id ?? 'Unclassified';
          // A category correction establishes a new assignment. Keep task and photo history.
          w.confirmation = false;
          delete w.note;
          delete w.proof;
          delete w.approvedAssignment;
          delete w.manualDepartment;
          const priority = computePriority({
            text: g.original_text,
            urgency: g.urgency,
            category: c,
            distinctCitizensInIncident: 1,
            communityScope: false,
          });
          if (priority.total_score > g.priority_score) {
            g.priority_score = priority.total_score;
            g.priority_band = priority.band;
            g.priority_breakdown = priority;
          }
          g.copilot_draft = null;
          g.category_id = c.category_id;
          g.category_name = c.category;
          g.subcategory_name = c.subcategory;
          g.sensitive ||= c.sensitive;
          g.identity_hiding ||= c.identity_hiding;
          g.department_id = c.responsible_department_id;
          g.department_name = c.responsible_department;
          g.due_at = new Date(Date.parse(g.submitted_at) + c.sla_days * 86400000).toISOString();
          if (w.level === 'Duty') w.deadline = g.due_at;
          w.assignment++;
          w.owner = `${g.department_id} · ${w.level}`;
          g.status = 'PENDING_HUMAN_REVIEW';
          g.policy_decision = 'MANUAL_ONLY';
          g.policy_rule_id = 'RULE_OFFICER_CLASSIFIED';
          applyPolicy(g, store.snapshot, now);
          const recoveryPrefix = isLegacyUnclassified ? 'Recovered unclassified case · ' : '';
          event(
            g,
            now,
            actor,
            `${recoveryPrefix}Classified as ${c.category_id} (was ${previous}) · ${redactPiiText(b.reason.slice(0, 250))}`,
          );
          classificationAudit = {
            grievance_id: g.id,
            actor,
            agent_name: 'OfficerClassification',
            model: 'human-officer-override',
            confidence: 1.0,
            operation: isLegacyUnclassified ? 'recover_unclassified_case' : 'classify_case',
            policy_decision: 'ALLOW',
            rule_id: isLegacyUnclassified ? 'RULE_LEGACY_UNCLASSIFIED_RECOVERED' : 'RULE_OFFICER_CLASSIFIED',
            policy_version: w.version,
            reasoning_summary: `${recoveryPrefix}Classified ${g.id} as ${c.category_id} (was ${previous}).`,
            trace_id: g.trace_id,
            span_json: { category_id: c.category_id, previous, recovery: isLegacyUnclassified, case_version: g.case_version + 1 },
            result: g.status,
          };
          break;
        }
        case 'answers': {
          if (authRequired() && p?.userId !== g.citizen_session_id) {
            res.status(403).json({ error: 'Only the reporter can answer follow-up questions.' });
            return;
          }
          const answers = Object.fromEntries(
            w.missing.filter((k) => Object.hasOwn(b.answers, k)).map((k) => [k, b.answers[k]]),
          );
          const previous = w.missing.length;
          applyPolicy(g, store.snapshot, now, answers);
          if (w.missing.length === previous) throw Error('Supply at least one valid answer');
          event(g, now, 'Citizen', 'Follow-up received');
          workflowAudit = {
            grievance_id: g.id,
            actor: 'Citizen',
            agent_name: 'CitizenFollowup',
            model: 'deterministic-control-plane',
            confidence: 1.0,
            operation: 'citizen_followup_answers',
            policy_decision: 'ALLOW',
            rule_id: 'RULE_POLICY_FOLLOWUP_RECEIVED',
            policy_version: w.version,
            reasoning_summary: `Citizen submitted follow-up answers (${Object.keys(answers).join(', ')}); remaining missing=${w.missing.length}.`,
            trace_id: g.trace_id,
            span_json: { answered_keys: Object.keys(answers), remaining_missing: w.missing.length },
            result: g.status,
          };
          break;
        }
        case 'escalate': {
          if (w.level === 'Human intervention') throw Error('Human intervention already requested');
          if (w.confirmation) throw Error('Waiting for citizen confirmation');
          if (typeof b.reason !== 'string' || !b.reason.trim()) throw Error('Provide an escalation reason');
          const previous = w.level;
          const reason = localOnlyCase(g) ? 'Officer escalation' : `Officer escalation · ${redactPiiText(b.reason.trim().slice(0, 300))}`;
          escalate(g, now, reason);
          alert = w.owner;
          workflowAudit = {
            grievance_id: g.id, actor, agent_name: 'EscalationLadder', model: 'human-officer-workflow',
            confidence: 1, operation: 'escalate_case', policy_decision: 'ALLOW', rule_id: 'RULE_MANUAL_ESCALATION',
            policy_version: w.version, trace_id: g.trace_id,
            reasoning_summary: `Officer escalated ${g.id} from ${previous} to ${w.level}.`,
            span_json: { from: previous, to: w.level, deadline: w.deadline }, result: w.level,
          };
          break;
        }
        case 'add':
          addTask(g, b.title, department(b.department), b.depends ?? [], now);
          workflowAudit = {
            grievance_id: g.id,
            actor,
            agent_name: 'FieldWorkflow',
            model: 'human-officer-workflow',
            confidence: 1.0,
            operation: 'add_field_task',
            policy_decision: 'ALLOW',
            rule_id: 'RULE_FIELD_TASK_ADDED',
            policy_version: w.version,
            reasoning_summary: redactPiiText(`Officer added field task under ${department(b.department)} (${w.tasks.length} total).`),
            trace_id: g.trace_id,
            span_json: { department_id: b.department, tasks_total: w.tasks.length },
            result: g.status,
          };
          break;
        case 'pipe': {
          if (w.tasks.length) throw Error('Tasks already exist');
          const choose = (pattern: RegExp) =>
            department(
              [...store.departments.values()].find((d) => pattern.test(d.department_name))?.department_id ??
                '',
            );
          addTask(g, 'Repair pipe', choose(/water supply/i), [], now);
          addTask(g, 'Inspect streetlight', choose(/electric/i), [], now);
          addTask(g, 'Restore road', choose(/public works|road inspection/i), ['T1'], now);
          workflowAudit = {
            grievance_id: g.id,
            actor,
            agent_name: 'FieldWorkflow',
            model: 'human-officer-workflow',
            confidence: 1.0,
            operation: 'plan_field_tasks',
            policy_decision: 'ALLOW',
            rule_id: 'RULE_FIELD_TASK_PLAN',
            policy_version: w.version,
            reasoning_summary: `Officer planned multi-department field tasks (${w.tasks.length} tasks).`,
            trace_id: g.trace_id,
            span_json: { tasks_total: w.tasks.length },
            result: g.status,
          };
          break;
        }
        case 'transfer':
        case 'done': {
          const t = w.tasks.find((t) => t.id === b.id);
          if (!t) throw Error('Unknown task');
          if (t.status === 'Escalated' && authRequired() && !['ADMIN', 'SUPERVISOR'].includes(p!.role))
            throw Error('Senior review required');
          changeTask(g, t, now, action === 'transfer' ? department(b.department) : undefined, b.reason);
          if (t.status === 'Escalated') alert = t.owner;
          workflowAudit = {
            grievance_id: g.id,
            actor,
            agent_name: 'FieldWorkflow',
            model: 'human-officer-workflow',
            confidence: 1.0,
            operation: action === 'transfer' ? 'transfer_field_task' : 'complete_field_task',
            policy_decision: 'ALLOW',
            rule_id: action === 'transfer' ? 'RULE_FIELD_TASK_TRANSFER' : 'RULE_FIELD_TASK_DONE',
            policy_version: w.version,
            reasoning_summary: redactPiiText(
              action === 'transfer'
                ? `Field task ${t.id} transferred to ${t.owner}.`
                : `Field task ${t.id} marked ${t.status} (${w.tasks.filter((x) => x.status === 'Done').length}/${w.tasks.length} done).`
            ),
            trace_id: g.trace_id,
            span_json: { task_id: t.id, task_status: t.status },
            result: g.status,
          };
          break;
        }
        case 'evidence': {
          const finding = await compareCasePhotos(g, b.before, b.after, v => canAccess(req, v).ok);
          if (w.finding) (w.priorFindings ??= []).push(w.finding);
          w.finding = finding;
          w.finding.submittedBy = actor;
          w.finding.submittedVersion = g.case_version + 1;
          if (needsEvidenceReview(w.finding)) alert = 'Evidence supervisor';
          event(
            g,
            now,
            actor,
            ['Before and after compared', ...finding.suspicious, ...finding.uncertain].join(' · '),
          );
          workflowAudit = {
            grievance_id: g.id,
            actor,
            agent_name: 'FieldEvidenceCheck',
            model: 'deterministic-control-plane',
            confidence: finding.suspicious.length ? 0.45 : 0.9,
            operation: 'verify_field_evidence',
            policy_decision: 'ALLOW',
            rule_id: 'RULE_FIELD_EVIDENCE_CHECKED',
            policy_version: w.version,
            reasoning_summary: `Field evidence photo comparison recorded (${finding.verdict}; suspicious=${finding.suspicious.length}).`,
            trace_id: g.trace_id,
            span_json: { verdict: finding.verdict, suspicious_count: finding.suspicious.length },
            result: finding.verdict,
          };
          break;
        }
        case 'review': {
          if (
            !w.finding || !needsEvidenceReview(w.finding) ||
            typeof b.reason !== 'string' || !b.reason.trim() ||
            (authRequired() &&
              (actor === w.finding.submittedBy || !['ADMIN', 'SUPERVISOR'].includes(p!.role)))
          )
            throw Error('A different supervisor must review the evidence and give a reason');
          w.finding.reviewed = true;
          event(g, now, actor, 'Evidence accepted · ' + redactPiiText(b.reason.slice(0, 300)));
          workflowAudit = {
            grievance_id: g.id,
            actor,
            agent_name: 'SupervisorEvidenceReview',
            model: 'human-supervisor-review',
            confidence: 1.0,
            operation: 'approve_field_evidence',
            policy_decision: 'ALLOW',
            rule_id: 'RULE_FIELD_EVIDENCE_APPROVED',
            policy_version: w.version,
            reasoning_summary: `Independent supervisor reviewed and accepted field photo evidence on ${g.id}.`,
            trace_id: g.trace_id,
            span_json: { reviewed: true },
            result: 'EVIDENCE_ACCEPTED',
          };
          break;
        }
        case 'completion': {
          if (typeof b.note !== 'string') throw Error('Record a completion note');
          w.note = redactPiiText(b.note.trim().slice(0, 500));
          const issues = blockers(g);
          if (issues.length) throw Error(issues.join(' · '));
          if (w.confirmation) throw Error('Already awaiting confirmation');
          delete w.proof;
          if (b.proof_base64 !== undefined && b.proof_base64 !== null) {
            if (typeof b.proof_base64 !== 'string' || (b.proof_mime != null && typeof b.proof_mime !== 'string')) {
              throw Error('Invalid proof photo');
            }
            if (b.proof_base64.trim()) {
              if (protectedCase(g)) throw Error('Completion photos are unavailable for restricted cases.');
              w.proof = await sanitizeCompletionProof(b.proof_base64, b.proof_mime, actor, now);
            }
          }
          w.confirmation = false;
          delete w.waitingSince;
          w.reminders = 0;
          w.attention = false;
          w.repairedAt = now;
          g.status = 'RESOLVED';
          g.resolution_actor = actor;
          g.resolution_notes = w.note;
          event(
            g,
            now,
            actor,
            w.proof
              ? 'Field work completed · proof image attached · case closed. Reopen the ticket if the issue persists.'
              : 'Field work completed · case closed. Reopen the ticket if the issue persists.',
            'closed',
          );
          alert = 'Citizen';
          workflowAudit = {
            grievance_id: g.id,
            actor,
            agent_name: 'FieldVerification',
            model: 'human-officer-workflow',
            confidence: 1.0,
            operation: 'submit_field_verification',
            policy_decision: 'ALLOW',
            rule_id: 'RULE_FIELD_VERIFIED',
            policy_version: w.version,
            reasoning_summary: w.proof
              ? `Field verification completed with proof image on ${g.id}; closure posted to the citizen ticket with a reopen option.`
              : `Field verification completed on ${g.id}; closure posted to the citizen ticket with a reopen option.`,
            trace_id: g.trace_id,
            span_json: {
              closed: true,
              citizen_ticket_updated: true,
              confirmation_requested: false,
              reopen_available: true,
              tasks_total: w.tasks.length,
              proof_attached: Boolean(w.proof),
              proof_sha256: w.proof?.sha256 ?? null,
            },
            result: 'CLOSED_TICKET_UPDATED',
          };
          break;
        }
        case 'inspection': {
          if (!['Accepted', 'Rejected'].includes(b.decision) || w.inspection)
            throw Error('Invalid inspection decision');
          if (
            !recurrence([...store.grievances.values()].filter((item) => canAccess(req, item).ok)).some(
              (x) => x.recurring && x.episodes.at(-1)?.id === g.id,
            )
          )
            throw Error('No active inspection proposal');
          if (b.decision === 'Accepted') alert = w.owner;
          w.inspection = b.decision;
          event(g, now, actor, `Preventive inspection · ${b.decision}`);
          workflowAudit = {
            grievance_id: g.id,
            actor,
            agent_name: 'PreventiveInspection',
            model: 'human-officer-workflow',
            confidence: 1.0,
            operation: 'review_preventive_inspection',
            policy_decision: 'ALLOW',
            rule_id: 'RULE_PREVENTIVE_INSPECTION',
            policy_version: w.version,
            reasoning_summary: `Officer recorded preventive inspection decision (${b.decision}) for ${g.id}.`,
            trace_id: g.trace_id,
            span_json: { decision: b.decision },
            result: String(b.decision).toUpperCase(),
          };
          break;
        }
        default:
          throw Error('Unknown workflow action');
      }
      if (w.confirmation && ['evidence', 'add', 'pipe'].includes(action)) {
        w.confirmation = false;
        delete w.waitingSince;
        delete w.note;
        delete w.proof;
        g.resolution_notes = null;
      }
      if (store.grievances.get(g.id)?.case_version !== b.version || activating)
        throw Error('Concurrent case update');
      g.case_version++;
      const publish = await persistence.runInTransactionAsync(
        () => {
          if (classificationAudit) store.appendAuditLog(classificationAudit);
          else if (workflowAudit) store.appendAuditLog(workflowAudit);
          if (alert) notify(store, g, `${g.id}:${action}:${g.case_version}`, alert, w.events.at(-1)!.reason);
          if (action === 'classify') stageTelegramUpdate(store, g, 'An officer updated the classification.');
          const approval = stageApproval(store, g, now);
          syncGrievanceGraph(store, g);
          persistence.persistGrievance(g);
          return approval;
        },
        { expectedCase: { id: g.id, version: b.version } },
      );
      publish?.();
      store.upsertGrievance(g);
      if (alias) res.status(alias.status ?? 200).json(alias.result(caseView(g), req, caseView(original)));
      else res.json(g);
    });
  router.post('/grievances/:id/workflow/:action', caseAction());
  return caseAction;
}
