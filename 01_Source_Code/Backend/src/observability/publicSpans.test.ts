import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentSpan, Grievance, ToolCallTrace } from '../../../Other_Files/shared/types.ts';
import { publicSpans } from './publicSpans.ts';

const privateText = 'Asha Patil, Station Road, Kinwat, 9822099887';
const time = '2026-11-20T07:00:00.000Z';
const review = { tool_mode: 'WRITE', policy_decision: 'ASK', status: 'PAUSED', rule_id: 'RULE_ASK_ALWAYS_MODE' } as const;

function span(agent_name: string, tool_name: string, args: ToolCallTrace['args'], result_payload?: ToolCallTrace['result_payload'],
  overrides: Partial<ToolCallTrace> = {}, metadata: AgentSpan['metadata'] = {}): AgentSpan {
  const call: ToolCallTrace = {
    tool_call_id: 'TC-acb123', tool_name, tool_mode: 'READ', args, result_payload,
    policy_decision: 'ALLOW', rule_id: 'RULE_READ_CATEGORY_MASTER', status: 'OK',
    duration_ms: 0.013, timestamp: time, result_summary: privateText, idempotency_key: 'APR-9001', ...overrides,
  };
  return {
    span_id: 'SPN-123abc', agent_name, status: call.status, latency_ms: 0.125, confidence: 0,
    summary: privateText, metadata: { ...metadata, locality: privateText }, tool_calls: [call],
  };
}

function project(...spans: AgentSpan[]) {
  const before = structuredClone(spans);
  const result = publicSpans({ spans, messages: [{ body: privateText }] } as Grievance);
  assert.deepEqual(spans, before);
  assert.doesNotMatch(JSON.stringify(result),
    /Asha|Patil|Station Road|Kinwat|9822099887|APR-|secret|example\.com|metadata|message|recipient|idempotency|approval_id|hash|digest|token|preview|normalized_english_query|locality|taluka/i);
  return result;
}

test('category lookup preserves public trace metadata, never the internal transcript', () => {
  const category = { category_id: 'C001', department_id: 'D001', sensitive: false, identity_hiding: false, sla_days: 3, policy_version: 2 };
  const [intake] = project(span('IntakeAgent', 'get_category_rules', { category_id: 'C001', text: privateText },
    { ...category, subcategory: privateText, payload: { message: privateText } }));
  assert.deepEqual(intake, {
    span_id: 'SPN-123abc', agent_name: 'IntakeAgent', status: 'OK', latency_ms: 0.125, confidence: 0,
    summary: 'Category C001 · Department D001', tool_calls: [{
      tool_call_id: 'TC-acb123', tool_name: 'get_category_rules', tool_mode: 'READ', args: { category_id: 'C001' },
      policy_decision: 'ALLOW', rule_id: 'RULE_READ_CATEGORY_MASTER', status: 'OK', duration_ms: 0.013,
      timestamp: time, result_summary: 'Category C001 · Department D001', result_payload: category,
    }],
  });
  const [missing] = project(span('IntakeAgent', 'get_category_rules', { category_id: 'UNMATCHED' }, { matched: false }));
  assert.match(missing.summary, /No matching category/);
});

test('retrieval preserves measured zero, limits IDs and withholds query and duplicate locations', () => {
  const args = { category_id: 'C001', retrieval_engine: 'tfidf-fallback', top_k: 5 };
  const [retrieval, incident] = project(
    span('RetrievalAgent', 'search_historical_cases', { ...args, normalized_english_query: privateText }, {
      retrieved_ids: ['GRV-00001', 'GRV-2025-0412', 'GRV-9822099887', { id: privateText }, 'APR-9001', 'GRV-00006'],
      p75_resolution_hours: 16.5, p75_sample_count: 3, advisory_only: true, evidence: [privateText],
    }, {}, { corpus_size: 800, pool_size: 34, top_similarity: 0, retrieval_engine: 'tfidf-fallback' }),
    span('IncidentAgent', 'detect_duplicate_incidents', { category_id: 'C001', taluka: 'Kinwat', locality: 'Station Road' }, {
      incident_id: 'INC-123', distinct_citizens: 2, has_open_duplicate_review: true,
      advisory_duplicate_decider: { reason: privateText },
    }),
  );
  assert.deepEqual(retrieval.tool_calls![0].args, args);
  assert.deepEqual(retrieval.tool_calls![0].result_payload, {
    retrieval_engine: 'tfidf-fallback', corpus_size: 800, pool_size: 34, retrieved_ids: ['GRV-00001', 'GRV-2025-0412'],
    top_similarity: 0, p75_resolution_hours: 16.5, p75_sample_count: 3, advisory_only: true,
  });
  assert.match(retrieval.summary, /2.*similarity: 0/);
  assert.deepEqual(incident.tool_calls![0].args, { category_id: 'C001' });
  assert.deepEqual(incident.tool_calls![0].result_payload, {
    incident_id: 'INC-123', distinct_citizens: 2, has_open_duplicate_review: true,
  });
  assert.match(incident.summary, /INC-123/);
});

test('safety and policy gates expose only typed decisions, scores, thresholds and flags', () => {
  const policy = { operation: 'create_work_order', actor: 'AI_SYSTEM', category_id: 'C003', confidence: 0.9,
    autonomy_mode: 'ASK_ALWAYS', hazard_tripwire: false, decider_escalated: true, untrusted_directive: true };
  const [safety, gate] = project(
    span('DeciderSafetyGate', 'evaluate_decider_and_tripwire', {
      model: privateText, proposed_category_id: 'C003', redacted_input_preview: privateText,
      thresholds: { danger_escalate_at: 0.3, category_fits_min: 0.8, protected_escalate_at: { value: privateText } },
    }, {
      status: 'OK', probabilities: { danger: 0, protected: -1, category_fits: 0.6, reason: privateText },
      tripwire_signals: [privateText], rule_fired: 'RULE_DECIDER_CATEGORY_MISMATCH',
    }, { ...review, tool_mode: 'POLICY_GATE', rule_id: 'RULE_DECIDER_CATEGORY_MISMATCH' }, { tripwire_triggered: false }),
    span('PolicyAgent', 'evaluate_policy_gate', { ...policy, used_fallback: 'false', location_missing: privateText },
      { decision: 'ASK', rule_id: 'RULE_ASK_ALWAYS_MODE', policy_version: 2, reason: privateText },
      { ...review, tool_mode: 'POLICY_GATE' }),
  );
  assert.deepEqual(safety.tool_calls![0].args, { proposed_category_id: 'C003', danger_escalate_at: 0.3, category_fits_min: 0.8 });
  assert.deepEqual(safety.tool_calls![0].result_payload, {
    status: 'OK', danger: 0, category_fits: 0.6, rule_fired: 'RULE_DECIDER_CATEGORY_MISMATCH', tripwire_triggered: false,
  });
  assert.deepEqual(gate.tool_calls![0].args, policy);
  assert.deepEqual(gate.tool_calls![0].result_payload, { decision: 'ASK', rule_id: 'RULE_ASK_ALWAYS_MODE', policy_version: 2 });
  assert.match(gate.summary, /ASK.*RULE_ASK_ALWAYS_MODE/);
});

test('SLA and control plane preserve historical outcomes without recipient, approval or digest fields', () => {
  const grievance_id = 'GRV-2026-1050';
  const sla = { urgency: 'Medium', distinct_citizens: 1, sla_days: 5 };
  const priority = { band: 'P2', total_score: 2.25, due_at: time, p75_hours: null, p75_sample_count: 0 };
  const [score, dispatch, hold] = project(
    span('PriorityAndSLAAgent', 'compute_priority_and_sla', sla, priority),
    span('ControlPlaneGate', 'create_work_order', { grievance_id, department_id: 'D003', recipient: 'staff@example.com' },
      undefined, { tool_mode: 'WRITE' }, { final_status: 'WORK_ORDER_DISPATCHED', ai_auto_closed: false }),
    span('ControlPlaneGate', 'request_human_review', { grievance_id, proposed_action: 'assign_department_and_dispatch',
      identity_hiding: false, token: 'secret' }, { approval_id: 'APR-9001', payload_hash_prefix: 'secret', status: 'PENDING_HUMAN_REVIEW' },
      { ...review, result_summary: 'APR-9001 digest=secret' }, { approval_id: 'APR-9001', payload_hash: 'secret' }),
  );
  assert.deepEqual(score.tool_calls![0].args, sla);
  assert.deepEqual(score.tool_calls![0].result_payload, priority);
  assert.match(score.summary, /P2.*5d/);
  assert.deepEqual(dispatch.tool_calls![0].args, { grievance_id, department_id: 'D003' });
  assert.deepEqual(dispatch.tool_calls![0].result_payload, { final_status: 'WORK_ORDER_DISPATCHED', ai_auto_closed: false });
  assert.deepEqual(hold.tool_calls![0].args, { grievance_id, proposed_action: 'assign_department_and_dispatch', identity_hiding: false });
  assert.deepEqual(hold.tool_calls![0].result_payload, { status: 'PENDING_HUMAN_REVIEW' });
  assert.match(hold.summary, /officer review/);
});

test('invalid or unknown fields cannot smuggle free text, nested payloads or bogus measurements', () => {
  const [bad, empty, unknown] = project(
    span('PriorityAndSLAAgent', 'compute_priority_and_sla', { urgency: 'Kinwat', sla_days: -2, distinct_citizens: 0.5 },
      { band: ['P2'], total_score: Infinity, due_at: `${time} Asha`, p75_hours: NaN, p75_sample_count: '1' }),
    span('RetrievalAgent', 'search_historical_cases', { category_id: 'Asha', top_k: {}, retrieval_engine: privateText },
      { retrieved_ids: [], p75_resolution_hours: null }, {}, { top_similarity: 0, corpus_size: -1, pool_size: 0 }),
    { ...span('Kinwat', privateText, { category_id: 'C001' }, { status: 'OK' },
      { rule_id: 'RULE_ASHA_PATIL', tool_call_id: 'secret', timestamp: privateText }), span_id: privateText },
  );
  assert.deepEqual(bad.tool_calls![0].args, {});
  assert.equal(bad.tool_calls![0].result_payload, undefined);
  assert.deepEqual(empty.tool_calls![0].args, {});
  assert.deepEqual(empty.tool_calls![0].result_payload, { retrieved_ids: [], pool_size: 0, p75_resolution_hours: null });
  assert.deepEqual(unknown.tool_calls![0].args, {});
  assert.equal(unknown.tool_calls![0].result_payload, undefined);
});

test('protected and historical cases expose no spans; legacy spans with no calls retain timing only', () => {
  const intake = span('IntakeAgent', 'get_category_rules', { category_id: 'C001' });
  const g = { spans: [intake] } as Grievance;
  for (const key of ['sensitive', 'identity_hiding', 'is_danger_case']) {
    assert.deepEqual(publicSpans({ ...g, [key]: true }), []);
  }
  assert.deepEqual(project(), []);
  const [legacy] = project({ ...intake, tool_calls: undefined, latency_ms: 0 });
  assert.equal(legacy.latency_ms, 0);
  assert.equal(legacy.summary, 'IntakeAgent · OK');
  assert.deepEqual(legacy.tool_calls, []);
});
