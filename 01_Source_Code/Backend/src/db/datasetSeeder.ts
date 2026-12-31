import cluster from 'node:cluster';
import type { CaseHistory, Grievance, GrievanceStatus } from '../../../Other_Files/shared/types.ts';
import { evaluateHazardTripwire } from '../agents/hazardTripwire.ts';
import { evaluateProactiveSlaRisk } from '../agents/incidentAndSla.ts';
import { evaluatePolicy } from '../controlPlane/policyEngine.ts';
import { computePriority } from '../controlPlane/priorityEngine.ts';
import { event, needsApproval, stageApproval, workflow } from '../workflow/cases.ts';
import { persistence } from './persistence.ts';
import type { NyayaFlowStore } from './store.ts';

const statuses = new Map<string, GrievanceStatus>([
  ['Submitted', 'SUBMITTED'],
  ['In Progress', 'IN_PROGRESS'],
  ['Closed', 'RESOLVED'],
  ['Resolved', 'RESOLVED'],
]);

// The source has calendar dates only. Use UTC consistently with the history loader.
function midnight(date: string) {
  const iso = `${date}T00:00:00.000Z`;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== iso) throw Error('Invalid dataset date');
  return iso;
}

function fromHistory(store: NyayaFlowStore, row: CaseHistory, now: string): Grievance {
  const category = store.categories.get(row.category_id);
  const department = store.departments.get(row.department_id);
  const status = statuses.get(row.status);
  if (
    row.data_origin !== 'SYNTHETIC_DEMO' || !row.grievance_id || !status ||
    !category || !department || category.responsible_department_id !== row.department_id ||
    category.sla_days !== row.sla_days
  ) {
    throw Error(`Invalid V1 demo record: ${row.grievance_id}`);
  }

  const submittedAt = midnight(row.submission_date);
  const resolved = status === 'RESOLVED';
  const repairedAt = row.resolution_date && midnight(row.resolution_date);
  const hazard = evaluateHazardTripwire(row.complaint_text);
  const sensitive = row.sensitive || category.sensitive || hazard.is_danger || hazard.is_protected;
  const identityHiding = row.identity_hiding || category.identity_hiding;
  if (
    resolved !== Boolean(repairedAt) || (repairedAt && repairedAt < submittedAt) ||
    resolved !== (row.resolution_actor !== 'NOT_RESOLVED') ||
    row.ai_auto_closed !== (row.resolution_actor === 'AI_SYSTEM_DEMO') ||
    (row.ai_auto_closed && (sensitive || identityHiding || !category.auto_resolution_allowed))
  ) {
    throw Error(`Inconsistent dataset resolution: ${row.grievance_id}`);
  }

  // Classification is supplied by the exact category and department keys in the CSV.
  const confidence = 1;
  const gate = evaluatePolicy({
    operation: 'assign_department',
    actor: 'AI_SYSTEM',
    autonomyMode: store.autonomyMode,
    confidence,
    category: { ...category, sensitive, identity_hiding: identityHiding },
    hazardTripwireTriggered: hazard.triggered,
    hazardTripwireRuleId: hazard.rule_id,
    locationMissing: !row.broad_location_taluka || !row.broad_location_locality,
  });
  const priority = computePriority({
    text: row.complaint_text,
    urgency: row.priority,
    category,
    distinctCitizensInIncident: 1,
  });
  const g: Grievance = {
    id: row.grievance_id,
    citizen_session_id: `dataset:${row.grievance_id}`,
    citizen_name_masked: 'Withheld',
    citizen_contact_masked: 'Withheld',
    original_text: row.complaint_text,
    normalized_english_query: row.complaint_text,
    ai_summary: sensitive || identityHiding ? category.subcategory : row.complaint_text,
    language: 'en',
    category_id: row.category_id,
    category_name: category.category,
    subcategory_name: category.subcategory,
    department_id: row.department_id,
    department_name: department.department_name,
    taluka: row.broad_location_taluka,
    locality: row.broad_location_locality,
    landmark: null,
    urgency: row.priority,
    sentiment: 'Neutral',
    confidence,
    priority_score: priority.total_score,
    priority_band: priority.band,
    priority_breakdown: priority,
    status,
    policy_decision: gate.decision,
    policy_rule_id: gate.rule_id,
    sensitive,
    identity_hiding: identityHiding,
    is_danger_case: hazard.is_danger,
    ai_auto_closed: row.ai_auto_closed,
    resolution_actor: repairedAt ? row.resolution_actor : null,
    resolution_notes: row.resolution_text || null,
    copilot_draft: null,
    incident_id: null,
    submitted_at: submittedAt,
    due_at: new Date(Date.parse(submittedAt) + row.sla_days * 86_400_000).toISOString(),
    case_version: 1,
    trace_id: `TRC-DS-${row.grievance_id}`,
    spans: [],
    expected_pipeline: [],
  };

  event(g, submittedAt, 'Dataset', 'Submitted');
  if (repairedAt) {
    workflow(g).repairedAt = repairedAt;
    event(g, repairedAt, row.resolution_actor, row.status);
  } else if (needsApproval(g)) {
    g.status = 'PENDING_HUMAN_REVIEW';
    event(g, now, 'Dataset', `${row.status} · assignment requires human review`);
  }
  return g;
}

const seeding = new WeakSet<NyayaFlowStore>();

function canSeed(store: NyayaFlowStore) {
  if (seeding.has(store) || store.autonomyMode === 'READ_ONLY') return false;
  if (process.env.NODE_ENV === 'production' && process.env.NYAYAFLOW_SEED_DEMO !== 'true') return false;
  if (store.snapshot || [...store.categories.values()].some(c => c.policy_version !== 1)) return false;
  if (store.grievances.size || store.approvals.size || store.incidents.size || store.alerts.size || store.outbox.length)
    return false;

  // REST chunks and the worker-to-primary SQLite relay lack an atomic commit acknowledgement.
  if (persistence.isSharedDbEnabled && !persistence.postgresPoolEnabled) return false;
  const { mode, persisted_counts } = persistence.getStatus(true);
  if (mode === 'sqlite' && cluster.isWorker && Number(process.env.NYAYAFLOW_ACTIVE_WORKERS) > 1 &&
      process.env.NYAYAFLOW_CLUSTER_SQLITE_IPC !== 'false') return false;
  return persisted_counts.grievances === 0;
}

/** Called after startup hydration and the primary worker's demo/lease checks. */
export async function seedGrievancesFromDataset(store: NyayaFlowStore) {
  const counts = {
    seeded_count: 0,
    open_count: 0,
    resolved_count: 0,
    review_count: 0,
    sensitive_count: 0,
    alerts_created: 0,
  };
  if (!canSeed(store)) return counts;

  const history = store.caseHistory;
  if (!history.length || new Set(history.map(h => h.grievance_id)).size !== history.length)
    throw Error('Expected a nonempty demo dataset with unique grievance IDs');

  seeding.add(store);
  try {
    return await persistence.runInTransactionAsync(() => {
      const now = store.getEffectiveNowIso();
      const cases: Grievance[] = [];
      for (const row of history) {
        const g = fromHistory(store, row, now);
        persistence.expectInsert(g.id);
        cases.push(g);
        // Approvals need a fresh review window even when the original SLA has elapsed.
        const publish = stageApproval(store, g, now);
        if (publish) {
          persistence.afterCommit(publish);
          counts.review_count++;
        }
        persistence.persistGrievance(g);
        if (g.sensitive) counts.sensitive_count++;
        if (g.status === 'RESOLVED') continue;

        counts.open_count++;
        const alert = evaluateProactiveSlaRisk({
          grievance: g,
          category: store.categories.get(row.category_id),
          effectiveNowIso: now,
          historicalDurations: store.getHistoricalDurations(row.category_id),
        });
        if (alert) {
          persistence.persistAlert(alert);
          persistence.afterCommit(() => store.alerts.set(alert.alert_id, alert));
          counts.alerts_created++;
        }
      }
      counts.seeded_count = cases.length;
      counts.resolved_count = cases.length - counts.open_count;
      store.appendAuditLog({
        grievance_id: 'SYSTEM',
        actor: 'SYSTEM_DATASET_SEED',
        agent_name: 'DatasetIngestor',
        model: 'deterministic-control-plane',
        confidence: 1,
        operation: 'seed_grievances_from_dataset',
        policy_decision: 'ALLOW',
        rule_id: 'RULE_DATASET_QUEUE_SEEDED',
        policy_version: 1,
        reasoning_summary: `Imported ${counts.seeded_count} demo grievances from CSV (${counts.open_count} open).`,
        trace_id: 'TRC-DS-IMPORT',
        span_json: { ...counts },
        result: 'SEEDED',
      });
      persistence.afterCommit(() => {
        for (const g of cases) store.upsertGrievance(g);
        store.rebuildVectorIndex();
      });
      return counts;
    });
  } finally {
    seeding.delete(store);
  }
}
