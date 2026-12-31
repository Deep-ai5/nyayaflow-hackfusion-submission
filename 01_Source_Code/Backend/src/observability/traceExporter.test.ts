import test from 'node:test';
import assert from 'node:assert/strict';
import type { Grievance, OutboxMessage } from '../../../Other_Files/shared/types.ts';
import {
  buildExpectedPipelineStages,
  buildLangfuseIngestionBatch,
  buildLangfuseOtelTracePayload,
  buildLangsmithRunPayloads,
  needsExternalTraceSync,
  initialTraceLinks,
  exportTraceToExternalPlatforms,
} from './traceExporter.ts';

const MOCK_SENSITIVE_GRIEVANCE: Grievance = {
  id: 'GRV-2026-9901',
  citizen_session_id: 'CIT-TEST',
  citizen_name_masked: 'M*** P***',
  citizen_contact_masked: '******2109',
  original_text: 'Corruption at Kinwat hospital, phone 9765432109',
  normalized_english_query: 'Corruption and misconduct at Kinwat Rural Hospital',
  ai_summary: 'Hospital misconduct complaint in Kinwat; contact 9765432109.',
  language: 'mr',
  category_id: 'C030',
  category_name: 'Governance & Integrity',
  subcategory_name: 'Corruption / Misconduct',
  department_id: 'D019',
  department_name: 'Vigilance Cell',
  taluka: 'Kinwat',
  locality: 'Kinwat Town',
  landmark: null,
  urgency: 'Immediate',
  sentiment: 'Distressed',
  confidence: 0.96,
  priority_score: 92,
  priority_band: 'P1',
  priority_breakdown: {
    severity_score: 40,
    urgency_score: 30,
    population_score: 22,
    total_score: 92,
    band: 'P1',
    distinct_citizens: 1,
    hazard_cues: [],
    floor_applied: true,
    reasons: ['Sensitive floor applied'],
  },
  status: 'PENDING_HUMAN_REVIEW',
  policy_decision: 'ASK',
  policy_rule_id: 'RULE_SENSITIVE_HUMAN_GATE',
  sensitive: true,
  identity_hiding: true,
  ai_auto_closed: false,
  resolution_actor: null,
  resolution_notes: null,
  copilot_draft: {
    summary: 'Hospital misconduct complaint in Kinwat.',
    recommended_department_id: 'D019',
    recommended_department_name: 'Vigilance Cell',
    action_plan: ['Route to confidential officer review'],
    citizen_reply_en: 'Logged securely.',
    citizen_reply_mr: 'नोंदवले आहे.',
    evidence_cases: [
      {
        grievance_id: 'GRV-2025-0412',
        complaint_text: 'Historical case',
        resolution_text: 'Officer inquiry completed',
        citizen_feedback: 'Resolved',
        data_origin: 'synthetic_nanded_corpus',
        taluka: 'Kinwat',
        locality: 'Kinwat Town',
        similarity_score: 0.89,
        resolution_actor: 'HUMAN_OFFICER',
        status: 'Resolved',
        advisory_label: 'Supporting Recommendation, Not Policy',
      },
    ],
    p75_resolution_hours: 48,
  },
  incident_id: null,
  submitted_at: '2026-11-20T07:00:00.000Z',
  due_at: '2026-11-22T07:00:00.000Z',
  case_version: 1,
  trace_id: 'TRC-test9901',
  retrieval_engine: 'gemini-embedding-2',
  spans: [
    { span_id: 'S1', agent_name: 'IntakeAgent', status: 'OK', latency_ms: 40, summary: 'Intake ok' },
    { span_id: 'S2', agent_name: 'RetrievalAgent', status: 'OK', latency_ms: 25, summary: 'RAG ok' },
    { span_id: 'S3', agent_name: 'PolicyAgent', status: 'PAUSED', latency_ms: 6, summary: 'ASK gate' },
    { span_id: 'S4', agent_name: 'ControlPlaneGate', status: 'PAUSED', latency_ms: 9, summary: 'Held' },
  ],
};

test('buildExpectedPipelineStages produces all 5 Section C stages with PII redacted', () => {
  const stages = buildExpectedPipelineStages(MOCK_SENSITIVE_GRIEVANCE, []);
  assert.equal(stages.length, 5);
  assert.deepEqual(
    stages.map((s) => s.label),
    [
      'Intake Agent (Audio/Text)',
      'Vector RAG Retrieval',
      'Policy Agent (Master Gate)',
      'Decision and current case status',
      'Webhook / Notification Action',
    ]
  );
  assert.deepEqual(stages.map((s) => s.stage_key), ['intake', 'rag', 'policy', 'decision', 'action']);
  assert.equal(stages[0]!.handoff_rationale.includes('9765432109'), false);
  // Ensure RAG stage captures retrieved case IDs and dense engine
  assert.deepEqual(stages[1]!.retrieved_case_ids, ['GRV-2025-0412']);
  assert.match(stages[1]!.summary, /gemini-embedding-2/);
  assert.equal(stages[1]!.outputs_preview.top_similarity, 0.89);
  assert.equal(stages[1]!.outputs_preview.p75_resolution_hours, 48);
  assert.doesNotMatch(stages[1]!.summary, /cosine/i);
  assert.deepEqual(stages.map((s) => s.latency_ms), [40, 25, 6, 0, 9]);
  // Ensure Policy stage explains sensitive block
  assert.equal(stages[2]!.status, 'PAUSED');
  assert.match(stages[2]!.handoff_rationale, /sensitive=true/);
});

test('public proof explains low-confidence review and includes case identifiers on exported traces', () => {
  const g = { ...MOCK_SENSITIVE_GRIEVANCE, sensitive: false, identity_hiding: false,
    policy_rule_id: 'RULE_HUMAN_APPROVAL_REQUIRED', confidence: 0.78 };
  const stages = buildExpectedPipelineStages(g);
  assert.match(stages[2].handoff_rationale, /78%.*85%.*officer review/);
  assert.equal(stages[3].inputs_preview.due_at, g.due_at);
  const { payload } = buildLangfuseOtelTracePayload(g, stages);
  const spans = payload.resourceSpans as { scopeSpans: { spans: { attributes: { key: string, value: { stringValue?: string } }[] }[] }[] }[];
  const attrs = spans[0].scopeSpans[0].spans[0].attributes;
  assert.equal(attrs.find(a => a.key === 'langfuse.trace.metadata.nyayaflow_trace_id')?.value.stringValue, g.trace_id);
  assert.equal(attrs.find(a => a.key === 'langfuse.trace.metadata.privacy_mode')?.value.stringValue, 'PII_REDACTED_COARSE_GEO_ONLY');
});

test('buildLangfuseIngestionBatch and buildLangsmithRunPayloads generate valid public redacted traces', () => {
  const stages = buildExpectedPipelineStages(MOCK_SENSITIVE_GRIEVANCE, []);
  const lf = buildLangfuseIngestionBatch(MOCK_SENSITIVE_GRIEVANCE, stages);
  assert.equal(lf.batch.length, 6); // 1 trace-create + 5 span-create
  const traceEvent = lf.batch[0] as { type: string; body: { public: boolean; input: { redacted_summary: string } } };
  assert.equal(traceEvent.type, 'trace-create');
  assert.equal(traceEvent.body.public, true);
  assert.equal(traceEvent.body.input.redacted_summary.includes('9765432109'), false);

  const ls = buildLangsmithRunPayloads(MOCK_SENSITIVE_GRIEVANCE, stages, 'nyayaflow-test');
  assert.equal(ls.runs.length, 6); // 1 parent chain + 5 child runs
  assert.equal((ls.runs[0] as { run_type: string }).run_type, 'chain');
  assert.equal((ls.runs[2] as { run_type: string }).run_type, 'retriever');
  assert.equal((ls.runs[5] as { run_type: string }).run_type, 'tool');
});

test('a historical case with no spans keeps its outcome without inferred retrieval or dispatch', () => {
  const g: Grievance = {
    ...MOCK_SENSITIVE_GRIEVANCE,
    sensitive: false,
    identity_hiding: false,
    policy_decision: 'ALLOW',
    policy_rule_id: 'RULE_ROUTINE_AUTO_RESOLVE',
    status: 'RESOLVED',
    ai_auto_closed: true,
    resolution_actor: 'AI_SYSTEM_DEMO',
    spans: [],
    retrieval_engine: undefined,
    copilot_draft: null,
  };
  const stages = buildExpectedPipelineStages(g);
  const [, rag, policy, decision, action] = stages;
  assert.deepEqual(stages.map((s) => s.latency_ms), [0, 0, 0, 0, 0]);
  assert.ok(stages.every((s) => s.outputs_preview.latency_samples === 0));
  assert.equal(rag.inputs_preview.corpus_size, null);
  assert.equal(rag.inputs_preview.pool_size, null);
  assert.equal(rag.inputs_preview.retrieval_engine, null);
  assert.equal(rag.outputs_preview.top_similarity, null);
  assert.equal(rag.outputs_preview.p75_resolution_hours, null);
  assert.match(rag.handoff_rationale, /P75 unavailable/);
  assert.doesNotMatch(JSON.stringify(rag), /800|48h|0\.000|no duplicate/i);
  assert.doesNotMatch(policy.handoff_rationale, /85%|passed cleanly|auto.clos/i);
  assert.equal(decision.outputs_preview.ai_auto_closed, true);
  assert.equal(decision.outputs_preview.resolution_actor, 'AI_SYSTEM_DEMO');
  assert.ok(!('simulated_completion' in decision.outputs_preview));
  assert.doesNotMatch(decision.handoff_rationale, /pending|remains open/i);
  assert.equal(action.outputs_preview.dispatched_count, 0);
  assert.doesNotMatch(action.summary, /awaiting|approval|sent/i);
  const { runs } = buildLangsmithRunPayloads(g, stages, 'test');
  assert.ok(runs.every((run) => run.start_time === g.submitted_at && run.end_time === g.submitted_at));
  assert.doesNotMatch(JSON.stringify([runs, buildLangfuseIngestionBatch(g, stages)]), /tfidf-fallback/);
});

test('retrieval uses recorded counts and scores and distinguishes an empty pool from missing telemetry', () => {
  const g = structuredClone(MOCK_SENSITIVE_GRIEVANCE);
  const retrieval = g.spans[1]!;
  g.retrieval_engine = undefined;
  retrieval.metadata = {
    retrieval_engine: 'tfidf-fallback',
    corpus_size: 1234,
    pool_size: 17,
    retrieved_ids: ['GRV-2025-0412', 'GRV-00068', 'APR-9001', 'private_name', 'GRV-9822099887'],
    top_similarity: 0,
  };
  g.copilot_draft!.evidence_cases[0]!.similarity_score = 0;
  g.copilot_draft!.p75_resolution_hours = 16.5;
  const rag = buildExpectedPipelineStages(g)[1]!;
  assert.equal(rag.inputs_preview.corpus_size, 1234);
  assert.equal(rag.inputs_preview.pool_size, 17);
  assert.deepEqual(rag.retrieved_case_ids, ['GRV-2025-0412', 'GRV-00068']);
  assert.equal(rag.outputs_preview.top_similarity, 0);
  assert.match(rag.summary, /tfidf-fallback.*similarity: 0/);
  assert.equal(rag.outputs_preview.p75_resolution_hours, 16.5);
  assert.match(rag.handoff_rationale, /1234.*17.*16\.5h/);

  retrieval.metadata = { corpus_size: 0, pool_size: 0, retrieved_ids: [], top_similarity: 0 };
  g.copilot_draft!.evidence_cases = [];
  g.copilot_draft!.p75_resolution_hours = 0;
  const empty = buildExpectedPipelineStages(g)[1]!;
  assert.equal(empty.inputs_preview.corpus_size, 0);
  assert.equal(empty.inputs_preview.pool_size, 0);
  assert.equal(empty.outputs_preview.top_similarity, null);
  assert.equal(empty.outputs_preview.p75_resolution_hours, null);
  assert.doesNotMatch(empty.summary, /similarity|cosine/);
  assert.doesNotMatch(empty.handoff_rationale, /0h|48h/);

  retrieval.metadata = { corpus_size: 'invalid', pool_size: -1 };
  retrieval.latency_ms = Number.NaN;
  const invalid = buildExpectedPipelineStages(g)[1]!;
  assert.equal(invalid.inputs_preview.corpus_size, null);
  assert.equal(invalid.inputs_preview.pool_size, null);
  assert.equal(invalid.latency_ms, 0);
  assert.equal(invalid.outputs_preview.latency_samples, 0);
});

test('all exporters use each span once and keep zero and sub-millisecond durations', () => {
  const g = structuredClone(MOCK_SENSITIVE_GRIEVANCE);
  g.spans = [
    { ...g.spans[0]!, latency_ms: 0 },
    { ...g.spans[1]!, latency_ms: 0.1 },
    { ...g.spans[1]!, agent_name: 'IncidentAgent', latency_ms: 0.2 },
    { ...g.spans[2]!, agent_name: 'DeciderSafetyGate', latency_ms: 1.125 },
    { ...g.spans[2]!, latency_ms: 0.375 },
    { ...g.spans[0]!, agent_name: 'PriorityAndSLAAgent', latency_ms: 0 },
    { ...g.spans[3]!, latency_ms: 0.001 },
  ];
  const stages = buildExpectedPipelineStages(g);
  assert.deepEqual(stages.map((s) => s.latency_ms), [0, 0.3, 1.5, 0, 0.001]);
  assert.deepEqual(stages.map((s) => s.outputs_preview.latency_samples), [1, 2, 2, 1, 1]);

  const legacy = buildLangfuseIngestionBatch(g, stages).batch;
  const { runs } = buildLangsmithRunPayloads(g, stages, 'test');
  const { payload } = buildLangfuseOtelTracePayload(g, stages);
  type OtelSpan = { startTimeUnixNano: string; endTimeUnixNano: string };
  const resources = payload.resourceSpans as { scopeSpans: { spans: OtelSpan[] }[] }[];
  const spans = resources[0]!.scopeSpans[0]!.spans;
  const start = BigInt(Date.parse(g.submitted_at)) * 1_000_000n;
  const offsets = [0n, 0n, 300_000n, 1_800_000n, 1_800_000n, 1_801_000n];
  const timestamps = ['000', '000', '000300', '001800', '001800', '001801']
    .map((fraction) => `2026-11-20T07:00:00.${fraction}Z`);
  assert.equal(runs[0]!.start_time, g.submitted_at);
  assert.equal(runs[0]!.end_time, timestamps[5]);
  assert.equal(spans[0]!.startTimeUnixNano, String(start));
  assert.equal(spans[0]!.endTimeUnixNano, String(start + offsets[5]!));
  for (let i = 1; i <= 5; i++) {
    const body = legacy[i]!.body as { startTime: string; endTime: string };
    assert.equal(body.startTime, timestamps[i - 1]);
    assert.equal(body.endTime, timestamps[i]);
    assert.equal(runs[i]!.start_time, body.startTime);
    assert.equal(runs[i]!.end_time, body.endTime);
    assert.equal(spans[i]!.startTimeUnixNano, String(start + offsets[i - 1]!));
    assert.equal(spans[i]!.endTimeUnixNano, String(start + offsets[i]!));
  }
  assert.match(String(runs[3]!.dotted_order), /\.20261120T070000000300Z/);
});

test('external timestamps use the submitted time, including the Unix epoch', () => {
  const g = { ...MOCK_SENSITIVE_GRIEVANCE, submitted_at: '1970-01-01T00:00:00.000Z' };
  assert.equal(buildLangfuseIngestionBatch(g, []).batch[0]!.timestamp, g.submitted_at);
  g.submitted_at = 'unknown';
  assert.throws(() => buildLangsmithRunPayloads(g, [], 'test'), /invalid trace submission time/);
});

test('public traces separate outbox results from external receipts and withhold contact details', () => {
  const decider = {
    status: 'OK', model: 'local-review', latency_ms: 0.4, escalate_to_human: true,
    rule_fired: null, is_danger: false, is_protected: false,
    probabilities: { danger: null, protected: null, category_fits: 0.5 },
    thresholds: { danger_escalate_at: 0.2, protected_escalate_at: 0.2, category_fits_min: 0.8 },
    reason: 'Reporter Name requested a call.', redacted_input_preview: 'Kinwat Town',
  };
  const g: Grievance = {
    ...structuredClone(MOCK_SENSITIVE_GRIEVANCE),
    sensitive: false,
    identity_hiding: false,
    ai_summary: 'Reporter Name lives at Kinwat Town, 9765432109.',
    status: 'RESOLVED',
    resolution_actor: 'officer@example.com',
    decider_result: decider,
  };
  g.spans[3]!.tool_calls = [{
    tool_call_id: 'TOOL-1', tool_name: 'request_human_review', tool_mode: 'WRITE',
    args: { recipient: 'private@example.com' }, result_summary: g.ai_summary,
    status: 'PAUSED', rule_id: g.policy_rule_id, policy_decision: 'ASK', duration_ms: 1, timestamp: g.submitted_at,
  }];
  const message: OutboxMessage = {
    message_id: 'MSG-1', idempotency_key: 'KEY-1', grievance_id: g.id,
    channel: 'SIMULATED_EMAIL', delivery_status: 'DELIVERED_TO_MOCK_OUTBOX', created_at: g.submitted_at,
    recipient: 'private@example.com', payload: { message: g.ai_summary },
    external_webhook_receipt: {
      target_host: 'private.example.com', ok: true, http_status: 204, latency_ms: 10, dispatched_at: g.submitted_at,
    },
    channel_receipts: [{
      channel: 'email', target_masked: 'pr***@example.com', ok: false, http_status: null,
      error: 'Could not reach private@example.com', latency_ms: 0, dispatched_at: g.submitted_at,
    }],
  };
  const blocked: OutboxMessage = {
    ...message, message_id: 'MSG-2', delivery_status: 'BLOCKED_REAL_CONTACT',
    channel_receipts: undefined, external_webhook_receipt: undefined,
  };
  const unrelated = { ...message, grievance_id: 'OTHER' };
  const stages = buildExpectedPipelineStages(g, [message, blocked, unrelated]);
  const action = stages[4]!;
  assert.equal(action.status, 'BLOCKED');
  assert.equal(action.inputs_preview.gate_operation, 'request_human_review');
  assert.equal(action.latency_ms, 9);
  assert.match(action.handoff_rationale, /1 successful, 1 failed/);
  assert.equal(action.outputs_preview.dispatched_count, 1);
  assert.equal(action.outputs_preview.blocked_count, 1);
  assert.equal(stages[3]!.outputs_preview.resolution_actor, 'Withheld');
  const deliveries = action.outputs_preview.deliveries as Record<string, unknown>[];
  assert.equal(deliveries.length, 2);
  assert.deepEqual(deliveries[0]!.external_webhook, { ok: true, http_status: 204, latency_ms: 10 });
  assert.deepEqual(deliveries[0]!.channel_receipts, [{ channel: 'email', ok: false, http_status: null, latency_ms: 0 }]);
  assert.equal(buildExpectedPipelineStages(g, [blocked])[4]!.outputs_preview.dispatched_count, 0);
  assert.equal(buildExpectedPipelineStages(g, [message])[4]!.status, 'OK');
  const all = JSON.stringify([
    stages, buildLangfuseIngestionBatch(g, stages), buildLangfuseOtelTracePayload(g, stages),
    buildLangsmithRunPayloads(g, stages, 'test'),
  ]);
  assert.doesNotMatch(all, /Kinwat|Reporter Name|9765432109|example\.com|recipient|target_host|target_masked/);
});

test('protected cases do not request an external trace sync', () => {
  const configured = {
    public_portal_enabled: true, langfuse_configured: true, langfuse_host: 'example',
    langsmith_configured: true, langsmith_project: 'test', embedding_engine: 'tfidf-fallback',
    embedding_model: 'tfidf-cosine-v1', cached_dense_vectors: 0,
  } as const;
  const g = { ...MOCK_SENSITIVE_GRIEVANCE, sensitive: false, identity_hiding: false };
  for (const flag of ['sensitive', 'identity_hiding', 'is_danger_case', 'injection_blocked']) {
    assert.equal(needsExternalTraceSync({ ...g, [flag]: true }, configured), false);
  }
  assert.equal(needsExternalTraceSync(g, configured), true);
});

test('configured trace exporters skip sandbox, historical and directive-blocked records', async t => {
  const before = process.env.LANGSMITH_API_KEY;
  t.after(() => {
    if (before === undefined) delete process.env.LANGSMITH_API_KEY;
    else process.env.LANGSMITH_API_KEY = before;
  });
  process.env.LANGSMITH_API_KEY = 'offline-placeholder';
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected export'));
  const g = { ...MOCK_SENSITIVE_GRIEVANCE, sensitive: false, identity_hiding: false };
  assert.equal(initialTraceLinks(g).langsmith.status, 'PENDING');
  assert.equal(initialTraceLinks(g, true).langsmith.configured, false);
  for (const caseRecord of [MOCK_SENSITIVE_GRIEVANCE, { ...g, spans: [] },
    { ...g, injection_blocked: true }, { ...g, policy_rule_id: 'RULE_PROMPT_INJECTION_BLOCKED' }]) {
    const links = await exportTraceToExternalPlatforms(caseRecord, []);
    assert.equal(links.langsmith.configured, false);
    assert.equal(links.langfuse.configured, false);
  }
  assert.equal(network.mock.callCount(), 0);
});
