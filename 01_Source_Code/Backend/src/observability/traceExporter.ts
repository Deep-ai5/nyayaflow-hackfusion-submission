import crypto from 'node:crypto';
import type {
  ExpectedPipelineStage,
  ExternalTraceLinks,
  Grievance,
  ObservabilityPlatformStatus,
  OutboxMessage,
  RetrievalEngineType,
} from '../../../Other_Files/shared/types.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';
import { TAU_AUTO } from '../controlPlane/policyEngine.ts';
import { publicCategoryId, publicEvidenceIds } from './publicSpans.ts';
import { localOnlyCase, protectedCase } from '../workflow/privacy.ts';
import { buildPublicTraceUrl, publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl.ts';
import { publicPortalOrigin } from './publicTrail.ts';
import { caseProgress, progressLabels } from '../../../Other_Files/shared/caseProgress.ts';

function envNonEmpty(key: string): string | null {
  const val = process.env[key]?.trim();
  if (!val || val.startsWith('MY_')) return null;
  return val;
}

export function getObservabilityPlatformStatus(params: {
  embeddingEngine: RetrievalEngineType;
  cachedDenseVectors: number;
}): ObservabilityPlatformStatus {
  const langfusePk = envNonEmpty('LANGFUSE_PUBLIC_KEY');
  const langfuseSk = envNonEmpty('LANGFUSE_SECRET_KEY');
  const langfuseHost = (
    envNonEmpty('LANGFUSE_BASE_URL') ||
    envNonEmpty('LANGFUSE_HOST') ||
    'https://cloud.langfuse.com'
  ).replace(/\/+$/, '');
  const langsmithKey = envNonEmpty('LANGSMITH_API_KEY');
  const langsmithProject = envNonEmpty('LANGSMITH_PROJECT') || 'nyayaflow-hackfusion';

  return {
    public_portal_enabled: true,
    langfuse_configured: Boolean(langfusePk && langfuseSk),
    langfuse_host: langfuseHost,
    langsmith_configured: Boolean(langsmithKey),
    langsmith_project: langsmithProject,
    embedding_engine: params.embeddingEngine,
    embedding_model:
      params.embeddingEngine === 'gemini-embedding-2' ? 'gemini-embedding-2' : 'tfidf-cosine-v1',
    cached_dense_vectors: params.cachedDenseVectors,
  };
}

function measurement(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function measuredCount(value: unknown): number | null {
  return Number.isSafeInteger(value) ? measurement(value) : null;
}

function isSimilarity(value: unknown): value is number {
  return typeof value === 'number' && value >= -1 && value <= 1;
}

function timedStage(
  durations: (number | undefined)[],
  stage: Omit<ExpectedPipelineStage, 'latency_ms'>
): ExpectedPipelineStage {
  const samples = durations.map(measurement).filter((ms) => ms !== null);
  return {
    ...stage,
    latency_ms: Number(samples.reduce((sum, ms) => sum + ms, 0).toFixed(3)),
    // The public numeric field is zero both for a missing span and a measured zero.
    outputs_preview: { ...stage.outputs_preview, latency_samples: samples.length },
  };
}

export function recordedEngine(grievance: Grievance): RetrievalEngineType | null {
  const engine = grievance.retrieval_engine ??
    grievance.spans?.find((s) => s.agent_name === 'RetrievalAgent')?.metadata?.retrieval_engine;
  return engine === 'gemini-embedding-2' || engine === 'tfidf-fallback' ? engine : null;
}

// All public payloads use the same input projection. Free text can include names
// and addresses even after phone and email redaction.
function publicTraceInput(grievance: Grievance) {
  const withheld = protectedCase(grievance);
  return {
    grievance_id: grievance.id,
    language: grievance.language,
    coarse_location: withheld || !grievance.taluka ? 'Withheld' : 'Nanded district',
    redacted_summary: withheld ? 'Withheld' : redactPiiText(grievance.subcategory_name),
  };
}

function publicTraceOutput(grievance: Grievance) {
  return {
    status: grievance.status,
    policy_decision: grievance.policy_decision,
    policy_rule_id: grievance.policy_rule_id,
    priority_band: grievance.priority_band,
    ai_auto_closed: grievance.ai_auto_closed,
  };
}

// A full decider response can also carry free-text reasons, previews and errors.
export function publicDecider(result: Grievance['decider_result']) {
  if (!result) return null;
  return {
    status: result.status,
    model: redactPiiText(result.model),
    latency_ms: measurement(result.latency_ms),
    escalate_to_human: result.escalate_to_human,
    rule_fired: result.rule_fired,
    is_danger: result.is_danger,
    is_protected: result.is_protected,
    probabilities: result.probabilities,
    thresholds: result.thresholds,
  };
}

function publicReceipt(receipt: { ok: boolean; http_status: number | null; latency_ms: number }) {
  return {
    ok: receipt.ok,
    http_status: receipt.http_status,
    latency_ms: measurement(receipt.latency_ms),
  };
}

/** Project the recorded spans and current case state onto the five Section C stages. */
export function buildExpectedPipelineStages(
  grievance: Grievance,
  relatedOutbox: OutboxMessage[] = []
): ExpectedPipelineStage[] {
  const intakeSpan = grievance.spans.find((s) => s.agent_name === 'IntakeAgent');
  const retrievalSpan = grievance.spans.find((s) => s.agent_name === 'RetrievalAgent');
  const incidentSpan = grievance.spans.find((s) => s.agent_name === 'IncidentAgent');
  const deciderSpan = grievance.spans.find((s) => s.agent_name === 'DeciderSafetyGate');
  const policySpan = grievance.spans.find((s) => s.agent_name === 'PolicyAgent');
  const prioritySpan = grievance.spans.find((s) => s.agent_name === 'PriorityAndSLAAgent');
  const gateSpan = grievance.spans.find((s) => s.agent_name === 'ControlPlaneGate');

  const retrieval = retrievalSpan?.metadata;
  const search = retrievalSpan?.tool_calls?.find((call) => call.tool_name === 'search_historical_cases');
  const categoryFilter = search?.args?.category_id;
  const corpusSize = measuredCount(retrieval?.corpus_size);
  const poolSize = measuredCount(retrieval?.pool_size);
  const retrievalEngine = recordedEngine(grievance);
  const evidence = grievance.copilot_draft?.evidence_cases ?? [];
  // The copilot may cite only a subset of the cases returned by the retriever.
  const rawIds = Array.isArray(retrieval?.retrieved_ids)
    ? retrieval.retrieved_ids
    : evidence.map((e) => e.grievance_id);
  const evidenceIds = publicEvidenceIds(rawIds);
  const scores = evidence.map((e) => e.similarity_score).filter(isSimilarity);
  const bestScore = isSimilarity(retrieval?.top_similarity)
    ? retrieval.top_similarity
    : scores.length ? Math.max(...scores) : null;
  // A zero score is meaningful only when retrieval actually returned a case.
  const topSimilarity = evidenceIds.length ? bestScore : null;
  const p75Samples = measuredCount(
    retrieval?.p75_sample_count ?? search?.result_payload?.p75_sample_count ?? prioritySpan?.metadata?.p75_sample_count
  );
  const p75Hours = measurement(
    grievance.copilot_draft?.p75_resolution_hours ??
      search?.result_payload?.p75_resolution_hours ??
      prioritySpan?.metadata?.p75_hours
  );
  // Older traces can have a recorded P75 without a sample count. A known empty
  // category sample takes precedence over a legacy estimate on the draft.
  const hasCategory = !!publicCategoryId(categoryFilter === undefined ? grievance.category_id : categoryFilter);
  const p75 = hasCategory && p75Hours && p75Samples !== 0 && poolSize !== 0 && corpusSize !== 0 ? p75Hours : null;

  const approvedByOfficer =
    grievance.workflow?.approvedAssignment != null &&
    grievance.workflow.approvedAssignment === grievance.workflow.assignment &&
    ['WORK_ORDER_DISPATCHED', 'IN_PROGRESS', 'RESOLVED'].includes(grievance.status);

  const rawPolicyStatus: ExpectedPipelineStage['status'] =
    grievance.policy_decision === 'ALLOW'
      ? 'OK'
      : grievance.policy_decision === 'ASK'
      ? 'PAUSED'
      : 'BLOCKED';
  const policyStatus: ExpectedPipelineStage['status'] =
    approvedByOfficer ? 'OK' : rawPolicyStatus;

  const progress = caseProgress(grievance);
  const reviewed = !!grievance.workflow && grievance.workflow.approvedAssignment === grievance.workflow.assignment;
  const isReviewed = reviewed || approvedByOfficer;
  const awaitingReview = progress.step === 'assignment' || progress.step === 'review' ||
    progress.step === 'confirmation' || grievance.status === 'REOPENED_DISPUTE';
  const w = grievance.workflow;
  const fieldEvidenceChecked = Boolean(w?.finding);
  const fieldEvidenceReviewed = Boolean(w?.finding?.reviewed);
  const fieldVerificationSubmitted = Boolean(w?.confirmation);
  const tasksTotal = w?.tasks.length ?? 0;
  const tasksDone = w?.tasks.filter((t) => t.status === 'Done').length ?? 0;
  const gateOperation = gateSpan?.tool_calls?.find((call) =>
    call.tool_name === 'create_work_order' || call.tool_name === 'request_human_review'
  )?.tool_name;
  const deliveries = relatedOutbox
    .filter((m) => m.grievance_id === grievance.id)
    .map((m) => ({
      channel: m.channel,
      delivery_status: m.delivery_status,
      external_webhook: m.external_webhook_receipt ? publicReceipt(m.external_webhook_receipt) : null,
      channel_receipts: (m.channel_receipts ?? []).map((r) => ({ channel: r.channel, ...publicReceipt(r) })),
    }));
  const count = (status: OutboxMessage['delivery_status']) => deliveries.filter(d => d.delivery_status === status).length;
  const recorded = count('RECORDED');
  const pending = count('PENDING');
  const blocked = count('BLOCKED_REAL_CONTACT');
  const simulated = count('DELIVERED_TO_MOCK_OUTBOX');
  // Legacy rows could store an external receipt alongside the simulation.
  // Count a dispatch only if a provider accepted at least one destination.
  const dispatched = deliveries.filter(d => d.external_webhook?.ok || d.channel_receipts.some(r => r.ok)).length;
  const receipts = deliveries.flatMap((d) => d.external_webhook
    ? [d.external_webhook, ...d.channel_receipts] : d.channel_receipts);
  const successful = receipts.filter((r) => r.ok).length;
  const failed = receipts.length - successful;
  const outcomes = [
    recorded && `${recorded} internal`, pending && `${pending} queued`, successful && `${successful} accepted by providers`,
    failed && `${failed} failed`, blocked && `${blocked} blocked`, simulated && `${simulated} simulated`,
  ].filter(Boolean);
  const actor = grievance.status === 'RESOLVED' ? grievance.resolution_actor : null;

  const decisionSummary =
    grievance.status === 'RESOLVED'
      ? `${grievance.status} · ${grievance.priority_band} · Resolved`
      : fieldVerificationSubmitted
      ? `${grievance.status} · ${grievance.priority_band} · Field Verified (Citizen Confirm Pending)`
      : fieldEvidenceChecked
      ? `${grievance.status} · ${grievance.priority_band} · Field Evidence ${fieldEvidenceReviewed ? 'Approved' : 'Checked'}`
      : grievance.status === 'IN_PROGRESS'
      ? `${grievance.status} · ${grievance.priority_band} · Field Work Active`
      : approvedByOfficer
      ? `${grievance.status} · ${grievance.priority_band} · Officer Approved`
      : `${grievance.status} · ${grievance.priority_band} · ${grievance.policy_decision}`;

  const decisionRationale =
    grievance.status === 'RESOLVED'
      ? 'The case record shows a resolution.'
      : fieldVerificationSubmitted
      ? 'Field work and verification were reported complete. Citizen confirmation is pending.'
      : fieldEvidenceChecked && fieldEvidenceReviewed
      ? 'A supervisor approved the field photographs. An officer can now record field completion.'
      : fieldEvidenceChecked
      ? 'Field photographs were compared. Complete the required checks and record field verification.'
      : grievance.status === 'IN_PROGRESS'
      ? 'Field work is active. Upload field verification evidence and submit completion when repaired.'
      : grievance.status === 'WORK_ORDER_DISPATCHED'
      ? 'The work order was issued. Field crew verification is next.'
      : awaitingReview
      ? 'The case remains open pending officer review and field verification.'
      : 'The case remains open pending field verification.';

  return [
    timedStage([intakeSpan?.latency_ms], {
      stage_number: 1,
      stage_key: 'intake',
      label: 'Intake Agent (Audio/Text)',
      agent_name: 'IntakeAgent',
      status: intakeSpan?.status === 'ALERT' ? 'PAUSED' : intakeSpan?.status ?? 'OK',
      summary: `${grievance.language.toUpperCase()} report · ${grievance.category_id ?? 'UNMATCHED'} · ${(grievance.confidence * 100).toFixed(0)}% confidence.`,
      handoff_rationale: grievance.category_id
        ? `The case record identifies category ${grievance.category_id} for routing and historical reference.`
        : 'No category match is recorded. Classification requires review.',
      inputs_preview: {
        language: grievance.language,
        coarse_location: publicTraceInput(grievance).coarse_location,
        identity_masked: grievance.identity_hiding,
      },
      outputs_preview: {
        category_id: grievance.category_id,
        department_id: grievance.department_id,
        confidence: grievance.confidence,
        urgency: /^(routine|low|medium|high|immediate|critical)$/i.test(grievance.urgency) ? grievance.urgency : null,
        sentiment: grievance.sentiment,
      },
    }),
    timedStage([retrievalSpan?.latency_ms, incidentSpan?.latency_ms], {
      stage_number: 2,
      stage_key: 'rag',
      label: 'Vector RAG Retrieval',
      agent_name: 'RetrievalAgent + IncidentAgent',
      status: retrievalSpan?.status === 'ALERT' ? 'PAUSED' : retrievalSpan?.status ?? (evidenceIds.length ? 'OK' : 'PAUSED'),
      summary: [
        evidenceIds.length ? `Historical references: ${evidenceIds.length}` : 'No historical references recorded',
        retrievalEngine,
        topSimilarity !== null && `top similarity: ${topSimilarity}`,
        grievance.incident_id && `incident: ${grievance.incident_id}`,
      ].filter(Boolean).join(' · '),
      handoff_rationale: [
        corpusSize !== null && `Historical corpus: ${corpusSize}.`,
        poolSize !== null && `Candidate pool: ${poolSize}.`,
        p75 === null ? 'Historical resolution P75 unavailable.' : `Historical resolution P75: ${p75}h.`,
        'Historical references are advisory. Policy controls dispatch.',
      ].filter(Boolean).join(' '),
      inputs_preview: {
        retrieval_engine: retrievalEngine,
        category_filter: publicCategoryId(categoryFilter) ?? null,
        corpus_size: corpusSize,
        pool_size: poolSize,
      },
      outputs_preview: {
        retrieved_case_ids: evidenceIds,
        top_similarity: topSimilarity,
        p75_resolution_hours: p75,
        p75_sample_count: p75Samples,
        incident_cluster: grievance.incident_id,
      },
      retrieved_case_ids: evidenceIds,
    }),
    timedStage([deciderSpan?.latency_ms ?? grievance.decider_result?.latency_ms, policySpan?.latency_ms], {
      stage_number: 3,
      stage_key: 'policy',
      label: 'Policy Agent (Master Gate)',
      agent_name: deciderSpan ? 'PolicyAgent + DeciderSafetyGate' : 'PolicyAgent',
      status: isReviewed ? 'OK' : policyStatus,
      summary: isReviewed
        ? `Work-order policy: ${grievance.policy_decision} (${grievance.policy_rule_id}) · Officer reviewed.`
        : `Work-order policy: ${grievance.policy_decision} (${grievance.policy_rule_id}).`,
      handoff_rationale: [
        protectedCase(grievance) ? `Case flags: sensitive=${grievance.sensitive}, identity_hiding=${grievance.identity_hiding}.` :
        grievance.policy_rule_id === 'RULE_HUMAN_APPROVAL_REQUIRED' && grievance.confidence < TAU_AUTO
          ? `Classification confidence (${Number((grievance.confidence * 100).toFixed(2))}%) fell below the ${TAU_AUTO * 100}% threshold for automatic dispatch.`
          : 'The policy engine checked the category and safety rules before dispatch.',
        isReviewed ? 'An officer reviewed the current assignment.'
          : policyStatus === 'OK' ? 'Policy permits work-order dispatch.'
          : policyStatus === 'PAUSED' ? 'Dispatch requires officer review.'
          : 'Policy blocks automated dispatch.',
      ].join(' '),
      inputs_preview: {
        category_id: grievance.category_id,
        sensitive: grievance.sensitive,
        identity_hiding: grievance.identity_hiding,
        confidence: grievance.confidence,
        decider: publicDecider(grievance.decider_result),
      },
      outputs_preview: {
        policy_decision: grievance.policy_decision,
        policy_rule_id: grievance.policy_rule_id,
        escalation_rule_id: grievance.escalation_rule_id ?? null,
        assignment_reviewed: reviewed,
        officer_approved: approvedByOfficer,
        engine: 'deterministic-control-plane (0 LLMs authority)',
      },
      policy_rule_id: grievance.policy_rule_id,
    }),
    timedStage([prioritySpan?.latency_ms], {
      stage_number: 4,
      stage_key: 'decision',
      label: 'Decision and current case status',
      agent_name: 'PriorityAndSLAAgent',
      status: progress.step === 'assignment' && policyStatus === 'BLOCKED' ? 'BLOCKED' : awaitingReview ? 'PAUSED' : 'OK',
      summary: `${progressLabels[progress.step]} · ${grievance.status} · ${grievance.priority_band}`,
      handoff_rationale: progress.detail,
      inputs_preview: {
        policy_decision: grievance.policy_decision,
        priority_band: grievance.priority_band,
        priority_score: grievance.priority_score,
        due_at: grievance.due_at,
      },
      outputs_preview: {
        final_status: grievance.status,
        workflow_step: progress.step,
        case_version: grievance.case_version,
        evidence_reviewed: !!grievance.workflow?.finding?.reviewed,
        awaiting_citizen_confirmation: !!grievance.workflow?.confirmation,
        ai_auto_closed: grievance.ai_auto_closed,
        officer_approved: approvedByOfficer,
        field_evidence_checked: fieldEvidenceChecked,
        field_verification_submitted: fieldVerificationSubmitted,
        tasks_done: tasksDone,
        tasks_total: tasksTotal,
        resolution_actor: actor === 'AI_SYSTEM_DEMO' || actor === 'HUMAN_OFFICER' ? actor : actor ? 'Withheld' : null,
      },
      policy_rule_id: grievance.policy_rule_id,
    }),
    timedStage([gateSpan?.latency_ms], {
      stage_number: 5,
      stage_key: 'action',
      label: 'Webhook / Notification Action',
      agent_name: 'ControlPlaneGate',
      status: blocked || count('FAILED') ? 'BLOCKED' : pending || count('PARTIAL') ? 'PAUSED'
        : deliveries.length ? 'OK' : policyStatus === 'BLOCKED' ? 'BLOCKED' : 'PAUSED',
      summary: outcomes.length
        ? `Outbox: ${outcomes.join(', ')}.`
        : 'No outbox activity recorded for this case.',
      handoff_rationale: [
        measurement(gateSpan?.latency_ms) === null
          ? 'Gate timing unavailable.'
          : 'Gate timing covers staging the review request or dispatch.',
        receipts.length
          ? `External receipts: ${successful} successful, ${failed} failed.`
          : 'No external delivery receipts recorded.',
      ].join(' '),
      inputs_preview: {
        department_id: grievance.department_id,
        identity_hiding: grievance.identity_hiding,
        gate_operation: gateOperation ?? null,
      },
      outputs_preview: {
        dispatched_count: dispatched,
        recorded_count: recorded,
        pending_count: pending,
        simulated_count: simulated,
        accepted_receipts: successful,
        failed_receipts: failed,
        blocked_count: blocked,
        deliveries,
      },
    }),
  ];
}

// Spans record elapsed time to the microsecond. Project the durations in stage
// order from submission, keeping zero-length spans and the same bounds in every export.
function traceTimeline(submittedAt: string, stages: ExpectedPipelineStage[]) {
  const baseMs = Date.parse(submittedAt);
  if (!Number.isFinite(baseMs)) throw new RangeError('Missing or invalid trace submission time.');

  const timestamp = (elapsedUs: number) => {
    const iso = new Date(baseMs + Math.floor(elapsedUs / 1000)).toISOString();
    const remainder = elapsedUs % 1000;
    return {
      iso: remainder ? `${iso.slice(0, -1)}${String(remainder).padStart(3, '0')}Z` : iso,
      unixNano: String(BigInt(baseMs) * 1_000_000n + BigInt(elapsedUs) * 1000n),
    };
  };

  const start = timestamp(0);
  let end = start;
  let elapsedUs = 0;
  const spans = stages.map((stage) => {
    const stageStart = end;
    elapsedUs += Math.round((measurement(stage.latency_ms) ?? 0) * 1000);
    end = timestamp(elapsedUs);
    return { stage, start: stageStart, end };
  });
  return { start, end, spans };
}

export function buildLangfuseIngestionBatch(
  grievance: Grievance,
  stages: ExpectedPipelineStage[]
): { batch: Record<string, unknown>[] } {
  const timeline = traceTimeline(grievance.submitted_at, stages);
  const engine = recordedEngine(grievance);
  const events: Record<string, unknown>[] = [
    {
      id: crypto.randomUUID(),
      type: 'trace-create',
      timestamp: timeline.start.iso,
      body: {
        id: grievance.trace_id,
        name: `NyayaFlow Pipeline · ${grievance.id}`,
        public: true,
        tags: [
          'nyayaflow',
          'hackfusion-4.0',
          grievance.policy_decision,
          ...(engine ? [engine] : []),
          ...(grievance.sensitive ? ['sensitive'] : ['routine']),
        ],
        input: publicTraceInput(grievance),
        output: publicTraceOutput(grievance),
        metadata: {
          privacy_mode: 'PII_REDACTED_COARSE_GEO_ONLY',
          category_id: grievance.category_id,
          department_id: grievance.department_id,
          confidence: grievance.confidence,
        },
      },
    },
  ];

  for (const { stage, start, end } of timeline.spans) {
    events.push({
      id: crypto.randomUUID(),
      type: 'span-create',
      timestamp: end.iso,
      body: {
        id: `${grievance.trace_id}-stage-${stage.stage_number}`,
        traceId: grievance.trace_id,
        name: `${stage.stage_number}. ${stage.label}`,
        startTime: start.iso,
        endTime: end.iso,
        level: stage.status === 'BLOCKED' ? 'WARNING' : 'DEFAULT',
        statusMessage: stage.summary,
        input: stage.inputs_preview,
        output: {
          ...stage.outputs_preview,
          handoff_rationale: stage.handoff_rationale,
        },
        metadata: {
          agent_name: stage.agent_name,
          policy_rule_id: stage.policy_rule_id ?? null,
        },
      },
    });
  }

  return { batch: events };
}

function deterministicHexId(seed: string, hexChars: number): string {
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, hexChars);
}

function deterministicUuidFromSeed(seed: string): string {
  const hex = deterministicHexId(seed, 32).split('');
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const raw = hex.join('');
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20, 32)}`;
}

const langfuseProjectIdCache = new Map<string, string>();

async function resolveLangfuseProjectId(
  langfuseHost: string,
  basicAuth: string
): Promise<string | null> {
  const envProjectId = envNonEmpty('LANGFUSE_PROJECT_ID');
  if (envProjectId) return envProjectId;

  const cacheKey = `${langfuseHost}:${basicAuth.slice(0, 16)}`;
  const cached = langfuseProjectIdCache.get(cacheKey);
  if (cached) return cached;

  try {
    const resp = await fetchWithTimeout(`${langfuseHost}/api/public/projects`, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${basicAuth}`,
      },
    }, 4500);
    if (!resp.ok) return null;
    const data = (await resp.json()) as { data?: Array<{ id?: string }> };
    const projectId = data?.data?.[0]?.id?.trim();
    if (projectId) {
      langfuseProjectIdCache.set(cacheKey, projectId);
      return projectId;
    }
  } catch {
    // Non-blocking fallback
  }
  return null;
}

export function buildLangfuseTraceUrl(
  langfuseHost: string,
  traceId: string,
  projectId?: string | null
): string {
  const cleanHost = langfuseHost.replace(/\/+$/, '');
  if (projectId) {
    return `${cleanHost}/project/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(traceId)}`;
  }
  return `${cleanHost}/traces/${encodeURIComponent(traceId)}`;
}

function toOtelStringAttr(key: string, value: string) {
  return { key, value: { stringValue: value } };
}

function toOtelBoolAttr(key: string, value: boolean) {
  return { key, value: { boolValue: value } };
}

function toOtelDoubleAttr(key: string, value: number) {
  return { key, value: { doubleValue: value } };
}

function toOtelStringArrayAttr(key: string, values: string[]) {
  return {
    key,
    value: {
      arrayValue: {
        values: values.map((v) => ({ stringValue: v })),
      },
    },
  };
}

/**
 * Builds a Langfuse v4 compliant OpenTelemetry OTLP/HTTP JSON payload
 * for POST /api/public/otel/v1/traces (replaces deprecated /api/public/ingestion).
 */
export function buildLangfuseOtelTracePayload(
  grievance: Grievance,
  stages: ExpectedPipelineStage[]
): { otelTraceId: string; payload: Record<string, unknown> } {
  const otelTraceId = deterministicHexId(`nyayaflow-otel-trace:${grievance.trace_id}`, 32);
  const rootSpanId = deterministicHexId(`nyayaflow-otel-root:${grievance.trace_id}`, 16);
  const timeline = traceTimeline(grievance.submitted_at, stages);
  const agentId = envNonEmpty('LANGSMITH_AGENT_ID') || 'nyayaflow';
  const agentEnv = envNonEmpty('LANGSMITH_AGENT_ENVIRONMENT') || 'local';

  const traceInput = JSON.stringify(publicTraceInput(grievance));
  const traceOutput = JSON.stringify(publicTraceOutput(grievance));

  const spans: Record<string, unknown>[] = [
    {
      traceId: otelTraceId,
      spanId: rootSpanId,
      name: `NyayaFlow Pipeline · ${grievance.id}`,
      kind: 1,
      startTimeUnixNano: timeline.start.unixNano,
      endTimeUnixNano: timeline.end.unixNano,
      status: { code: 1 },
      attributes: [
        toOtelStringAttr('langfuse.trace.name', `NyayaFlow Pipeline · ${grievance.id}`),
        toOtelBoolAttr('langfuse.trace.public', true),
        toOtelStringAttr('langfuse.trace.metadata.nyayaflow_trace_id', grievance.trace_id),
        toOtelStringAttr('langfuse.trace.metadata.privacy_mode', 'PII_REDACTED_COARSE_GEO_ONLY'),
        toOtelStringArrayAttr('langfuse.trace.tags', [
          agentId,
          agentEnv,
          'hackfusion-4.0',
          grievance.policy_decision,
          grievance.policy_rule_id,
        ]),
        toOtelStringAttr('langfuse.trace.input', traceInput),
        toOtelStringAttr('langfuse.trace.output', traceOutput),
        toOtelStringAttr('langfuse.observation.type', 'chain'),
        toOtelStringAttr('langfuse.observation.input', traceInput),
        toOtelStringAttr('langfuse.observation.output', traceOutput),
        toOtelStringAttr('langfuse.observation.metadata.nyayaflow_trace_id', grievance.trace_id),
        toOtelStringAttr('langfuse.observation.metadata.privacy_mode', 'PII_REDACTED_COARSE_GEO_ONLY'),
        toOtelStringAttr('langfuse.observation.metadata.category_id', grievance.category_id || 'UNMATCHED'),
        toOtelDoubleAttr('langfuse.observation.metadata.deterministic_confidence', grievance.confidence),
      ],
    },
  ];

  for (const { stage, start, end } of timeline.spans) {
    const childSpanId = deterministicHexId(
      `nyayaflow-otel-stage:${grievance.trace_id}:${stage.stage_number}`,
      16
    );
    spans.push({
      traceId: otelTraceId,
      spanId: childSpanId,
      parentSpanId: rootSpanId,
      name: `${stage.stage_number}. ${stage.label}`,
      kind: 1,
      startTimeUnixNano: start.unixNano,
      endTimeUnixNano: end.unixNano,
      status: { code: 1 },
      attributes: [
        toOtelStringAttr(
          'langfuse.observation.type',
          stage.stage_key === 'rag' ? 'retriever' : stage.stage_key === 'action' ? 'tool' : 'span'
        ),
        toOtelStringAttr('langfuse.observation.level', stage.status === 'BLOCKED' ? 'WARNING' : 'DEFAULT'),
        toOtelStringAttr('langfuse.observation.status_message', stage.summary),
        toOtelStringAttr('langfuse.observation.input', JSON.stringify(stage.inputs_preview)),
        toOtelStringAttr(
          'langfuse.observation.output',
          JSON.stringify({
            ...stage.outputs_preview,
            handoff_rationale: stage.handoff_rationale,
          })
        ),
        toOtelStringAttr('langfuse.observation.metadata.agent_name', stage.agent_name),
        toOtelStringAttr('langfuse.observation.metadata.policy_rule_id', stage.policy_rule_id ?? 'NONE'),
      ],
    });
  }

  return {
    otelTraceId,
    payload: {
      resourceSpans: [
        {
          resource: {
            attributes: [
              toOtelStringAttr('service.name', agentId),
              toOtelStringAttr('deployment.environment', agentEnv),
            ],
          },
          scopeSpans: [
            {
              scope: { name: 'nyayaflow.control_plane', version: '1.0.0' },
              spans,
            },
          ],
        },
      ],
    },
  };
}

function formatLangsmithDottedPart(iso: string, runId: string): string {
  const [seconds, fraction] = iso.slice(0, -1).split('.');
  return `${seconds.replace(/[-:]/g, '')}${fraction.padEnd(6, '0')}Z${runId}`;
}

export function buildLangsmithRunPayloads(
  grievance: Grievance,
  stages: ExpectedPipelineStage[],
  projectName: string,
  options?: { agentId?: string; agentEnvironment?: string }
): { rootRunId: string; runs: Record<string, unknown>[] } {
  const rootRunId = deterministicUuidFromSeed(`nyayaflow-langsmith-root:${grievance.trace_id}`);
  const timeline = traceTimeline(grievance.submitted_at, stages);
  const agentId = options?.agentId || envNonEmpty('LANGSMITH_AGENT_ID') || 'nyayaflow';
  const agentEnv =
    options?.agentEnvironment || envNonEmpty('LANGSMITH_AGENT_ENVIRONMENT') || 'local';
  const rootDotted = formatLangsmithDottedPart(timeline.start.iso, rootRunId);

  const rootRun: Record<string, unknown> = {
    id: rootRunId,
    trace_id: rootRunId,
    dotted_order: rootDotted,
    name: `NyayaFlow Pipeline · ${grievance.id}`,
    run_type: 'chain',
    session_name: projectName,
    start_time: timeline.start.iso,
    end_time: timeline.end.iso,
    inputs: publicTraceInput(grievance),
    outputs: publicTraceOutput(grievance),
    extra: {
      metadata: {
        agent_id: agentId,
        agent_environment: agentEnv,
        nyayaflow_trace_id: grievance.trace_id,
        privacy_mode: 'PII_REDACTED_COARSE_GEO_ONLY',
        retrieval_engine: recordedEngine(grievance),
        category_id: grievance.category_id,
        sensitive: grievance.sensitive,
        identity_hiding: grievance.identity_hiding,
        confidence: grievance.confidence,
      },
    },
    tags: [agentId, agentEnv, 'hackfusion-4.0', grievance.policy_decision, grievance.policy_rule_id],
  };

  const runs: Record<string, unknown>[] = [rootRun];
  for (const { stage, start, end } of timeline.spans) {
    const childId = deterministicUuidFromSeed(
      `nyayaflow-langsmith-stage:${grievance.trace_id}:${stage.stage_number}`
    );
    runs.push({
      id: childId,
      trace_id: rootRunId,
      parent_run_id: rootRunId,
      dotted_order: `${rootDotted}.${formatLangsmithDottedPart(start.iso, childId)}`,
      name: `${stage.stage_number}. ${stage.label}`,
      run_type:
        stage.stage_key === 'rag' ? 'retriever' : stage.stage_key === 'action' ? 'tool' : 'chain',
      session_name: projectName,
      start_time: start.iso,
      end_time: end.iso,
      inputs: stage.inputs_preview,
      outputs: {
        summary: stage.summary,
        handoff_rationale: stage.handoff_rationale,
        ...stage.outputs_preview,
      },
      extra: {
        metadata: {
          agent_id: agentId,
          agent_environment: agentEnv,
          agent_name: stage.agent_name,
          policy_rule_id: stage.policy_rule_id ?? null,
        },
      },
      tags: [agentId, stage.stage_key, stage.status],
    });
  }

  return { rootRunId, runs };
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLangsmithShareToken(
  langsmithEndpoint: string,
  langsmithKey: string,
  runId: string
): Promise<string | null> {
  const extractToken = async (resp: Response): Promise<string | null> => {
    if (!resp.ok) return null;
    try {
      const json = (await resp.json()) as { share_token?: string; share_id?: string };
      return json.share_token || json.share_id || null;
    } catch {
      return null;
    }
  };

  try {
    const existing = await extractToken(
      await fetchWithTimeout(
        `${langsmithEndpoint}/api/v1/runs/${runId}/share`,
        {
          method: 'GET',
          headers: { 'X-Api-Key': langsmithKey },
        },
        4000
      )
    );
    if (existing) return existing;
  } catch {
    // Run may not be shared yet
  }

  try {
    const created = await fetchWithTimeout(
      `${langsmithEndpoint}/api/v1/runs/${runId}/share`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': langsmithKey,
        },
        body: JSON.stringify({}),
      },
      5000
    );
    const token = await extractToken(created);
    if (token) return token;

    if (created.status === 409) {
      const retryGet = await extractToken(
        await fetchWithTimeout(
          `${langsmithEndpoint}/api/v1/runs/${runId}/share`,
          {
            method: 'GET',
            headers: { 'X-Api-Key': langsmithKey },
          },
          4000
        )
      );
      if (retryGet) return retryGet;
    }
  } catch {
    // Ignore transient share failure
  }

  return null;
}

export function initialTraceLinks(grievance: Grievance, sandbox = false): ExternalTraceLinks {
  const allowed = !sandbox && !localOnlyCase(grievance) && grievance.spans?.length !== 0;
  const status = (configured: boolean): ExternalTraceLinks['langfuse'] => ({
    configured, status: configured ? 'PENDING' : 'SKIPPED_NOT_CONFIGURED', trace_url: null,
  });
  return {
    public_portal_url: buildPublicTraceUrl(grievance.trace_id, {
      explicitPublicUrl: publicPortalOrigin(), appUrl: process.env.APP_URL,
    }),
    langfuse: status(allowed && !!envNonEmpty('LANGFUSE_PUBLIC_KEY') && !!envNonEmpty('LANGFUSE_SECRET_KEY')),
    langsmith: status(allowed && !!envNonEmpty('LANGSMITH_API_KEY')),
  };
}

export async function exportTraceToExternalPlatforms(
  grievance: Grievance,
  stages: ExpectedPipelineStage[]
): Promise<ExternalTraceLinks> {
  const links = initialTraceLinks(grievance);
  if (!links.langfuse.configured && !links.langsmith.configured) return links;
  const langfusePk = envNonEmpty('LANGFUSE_PUBLIC_KEY');
  const langfuseSk = envNonEmpty('LANGFUSE_SECRET_KEY');
  const langfuseHost = (
    envNonEmpty('LANGFUSE_BASE_URL') ||
    envNonEmpty('LANGFUSE_HOST') ||
    'https://cloud.langfuse.com'
  ).replace(/\/+$/, '');

  const langsmithKey = envNonEmpty('LANGSMITH_API_KEY');
  const langsmithProject = envNonEmpty('LANGSMITH_PROJECT') || 'nyayaflow-hackfusion';
  const langsmithEndpoint = (
    envNonEmpty('LANGSMITH_ENDPOINT') || 'https://api.smith.langchain.com'
  ).replace(/\/+$/, '');
  const langsmithAgentId = envNonEmpty('LANGSMITH_AGENT_ID') || 'nyayaflow';
  const langsmithAgentEnv = envNonEmpty('LANGSMITH_AGENT_ENVIRONMENT') || 'local';

  const tasks: Promise<void>[] = [];

  if (langfusePk && langfuseSk) {
    links.langfuse.configured = true;
    tasks.push(
      (async () => {
        try {
          const auth = Buffer.from(`${langfusePk}:${langfuseSk}`).toString('base64');
          const { httpsPostJsonIpv4 } = await import('../controlPlane/notificationChannels.ts');
          const { otelTraceId, payload } = buildLangfuseOtelTracePayload(grievance, stages);

          const [otelResp, projectId] = await Promise.all([
            httpsPostJsonIpv4(
              `${langfuseHost}/api/public/otel/v1/traces`,
              payload,
              8000,
              { Authorization: `Basic ${auth}` }
            ),
            resolveLangfuseProjectId(langfuseHost, auth),
          ]);

          if (otelResp.status >= 200 && otelResp.status < 300) {
            links.langfuse.status = 'EXPORTED';
            links.langfuse.trace_url = buildLangfuseTraceUrl(langfuseHost, otelTraceId, projectId);
            return;
          }

          // Fallback to legacy /api/public/ingestion only for older v2/v3 self-hosted instances
          if (otelResp.status === 404) {
            const batchBody = buildLangfuseIngestionBatch(grievance, stages);
            const resp = await httpsPostJsonIpv4(
              `${langfuseHost}/api/public/ingestion`,
              batchBody,
              8000,
              { Authorization: `Basic ${auth}` }
            );
            if ((resp.status >= 200 && resp.status < 300) || resp.status === 207) {
              links.langfuse.status = 'EXPORTED';
              links.langfuse.trace_url = buildLangfuseTraceUrl(
                langfuseHost,
                grievance.trace_id,
                projectId
              );
              return;
            }
            links.langfuse.status = 'ERROR';
            links.langfuse.error = `Langfuse HTTP ${resp.status}`;
            return;
          }

          links.langfuse.status = 'ERROR';
          links.langfuse.error = `Langfuse OTLP HTTP ${otelResp.status}`;
        } catch (err) {
          links.langfuse.status = 'ERROR';
            links.langfuse.error = 'Langfuse export error';
        }
      })()
    );
  }

  if (langsmithKey) {
    links.langsmith.configured = true;
    tasks.push(
      (async () => {
        try {
          const { rootRunId, runs } = buildLangsmithRunPayloads(
            grievance,
            stages,
            langsmithProject,
            { agentId: langsmithAgentId, agentEnvironment: langsmithAgentEnv }
          );

          // Fast check: if already shared on LangSmith from a prior export, reuse the public share URL immediately
          let shareToken = await fetchLangsmithShareToken(langsmithEndpoint, langsmithKey, rootRunId);

          if (!shareToken) {
            const batchResp = await fetchWithTimeout(`${langsmithEndpoint}/runs/batch`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Api-Key': langsmithKey,
              },
              body: JSON.stringify({ post: runs }),
            });

            if (!batchResp.ok && batchResp.status !== 409) {
              for (const run of runs) {
                const resp = await fetchWithTimeout(`${langsmithEndpoint}/api/v1/runs`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-Api-Key': langsmithKey,
                  },
                  body: JSON.stringify(run),
                });
                if (!resp.ok && resp.status !== 409) {
                  throw new Error(`LangSmith HTTP ${resp.status}`);
                }
              }
            }

            // LangSmith /runs/batch ingests asynchronously (~1-4s); poll share endpoint until token resolves
            const shareDelaysMs = [600, 1100, 1600, 2200];
            for (const delayMs of shareDelaysMs) {
              await new Promise((resolve) => setTimeout(resolve, delayMs));
              shareToken = await fetchLangsmithShareToken(langsmithEndpoint, langsmithKey, rootRunId);
              if (shareToken) break;
            }
          }

          const share = shareToken && publicLangsmithUrl(`https://smith.langchain.com/public/${shareToken}/r`);
          if (share) {
            links.langsmith.status = 'EXPORTED';
            links.langsmith.trace_url = share;
          } else {
            links.langsmith.status = 'ERROR';
            links.langsmith.error = 'Public share unavailable. Retry sync.';
          }
        } catch (err) {
          links.langsmith.status = 'ERROR';
          links.langsmith.error = 'LangSmith export error';
        }
      })()
    );
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return links;
}

export function needsExternalTraceSync(
  grievance: Grievance | undefined,
  observability: ObservabilityPlatformStatus
): boolean {
  if (!grievance || localOnlyCase(grievance) || grievance.spans?.length === 0) return false;
  const ext = grievance.external_traces;
  if (observability.langfuse_configured) {
    const lfUrl = ext?.langfuse?.trace_url || '';
    const hasBrokenLangfuseUrl = !lfUrl || !lfUrl.includes('/project/');
    if (hasBrokenLangfuseUrl) return true;
  }
  if (observability.langsmith_configured) {
    if (!publicLangsmithUrl(ext?.langsmith?.trace_url)) return true;
  }
  return false;
}
