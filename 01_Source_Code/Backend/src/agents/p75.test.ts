import assert from 'node:assert/strict';
import test from 'node:test';
import { persistence } from '../db/persistence.ts';
import { NyayaFlowStore } from '../db/store.ts';
import { buildExpectedPipelineStages } from '../observability/traceExporter.ts';
import { computeHistoricalP75Hours, evaluateProactiveSlaRisk } from './incidentAndSla.ts';
import { advanceDemoClockAndEvaluateSla, runGrievancePipeline } from './pipeline.ts';

test.beforeEach(t => {
  if (!('mock' in t)) return;
  t.mock.method(Date, 'now', () => Date.UTC(2026, 0, 1));
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  t.after(() => assert.equal(network.mock.callCount(), 0));
});

// Include a long resolution in another category to catch district-wide fallbacks.
function storeWithHistory(hours: (number | null)[]) {
  const store = new NyayaFlowStore();
  const category = store.categories.get('C001')!;
  const rows = store.getHistoryPool(category.category_id);
  const other = store.caseHistory.find(h => h.department_id !== category.responsible_department_id)!;
  store.caseHistory = [
    ...hours.map((resolution_hours, i) => ({ ...rows[i], resolution_hours })),
    { ...other, resolution_hours: 144 },
  ];
  store.installSnapshot({
    version: 2, digest: 'test', fields: {}, rules: {}, departments: [...store.departments.values()],
    categories: [{ ...category, sla_days: 1, fields: [], mode: 'original', hours: [6, 3] }],
  });
  return store;
}

const submit = (store: NyayaFlowStore, category_id: string | null) => runGrievancePipeline(store, {
  original_text: 'Pothole on Market Road', normalized_english_query: 'Pothole on Market Road',
  language: 'en', category_id, taluka: 'Nanded', locality: 'Market Road',
  urgency: 'Medium', sentiment: 'Neutral', confidence: 0.9,
});

test('category and department P75 require finite positive samples in the applicable history', () => {
  const store = storeWithHistory([null, 0, -1, NaN, Infinity]);
  assert.deepEqual(store.allHistoryDurations, [144]);
  for (const id of ['C001', 'UNKNOWN', null]) {
    assert.equal(computeHistoricalP75Hours(store.caseHistory, id, 5), 0);
    assert.equal(store.getHistoricalP75Hours(id, 2), 0);
    assert.deepEqual(store.getHistoricalDurations(id), []);
  }
  const { bottlenecks } = store.getBottlenecksAndHotspots();
  const dept = bottlenecks.find(b => b.department_id === 'D001')!;
  assert.equal(dept.p75_hours, 0);
  assert.equal(dept.bottleneck_ratio, 0);
  assert.equal(dept.sla_hours, 24);
  assert.equal(dept.risk_level, 'NOMINAL');
  const unmapped = bottlenecks.find(b => b.p75_hours === 144)!;
  assert.equal(unmapped.sla_hours, 0);
  assert.equal(unmapped.bottleneck_ratio, 0);
});

test('intake and demo clock distinguish missing forecasts from elapsed-time and deadline alerts', () =>
  persistence.runInSandbox(async () => {
    const store = storeWithHistory([null]);
    const g = await submit(store, 'C001');
    assert.equal(g.due_at, '2026-01-02T00:00:00.000Z');
    assert.deepEqual(g.workflow?.hours, [6, 3]);
    assert.equal(g.copilot_draft?.p75_resolution_hours, 0);
    const retrieval = g.spans.find(s => s.agent_name === 'RetrievalAgent')!;
    const priority = g.spans.find(s => s.agent_name === 'PriorityAndSLAAgent')!;
    assert.equal(retrieval.metadata?.pool_size, 1);
    for (const span of [retrieval, priority]) {
      assert.match(span.summary, /P75 unavailable/);
      assert.equal(span.metadata?.p75_sample_count, 0);
    }
    assert.equal(retrieval.tool_calls?.[0].result_payload?.p75_resolution_hours, null);
    assert.equal(priority.tool_calls?.[0].result_payload?.p75_hours, null);
    assert.equal(priority.metadata?.p75_hours, null);
    assert.equal(g.expected_pipeline?.[1].outputs_preview.p75_resolution_hours, null);

    // A legacy estimate cannot override a known empty sample or drive a forecast.
    g.copilot_draft!.p75_resolution_hours = 48;
    const rag = buildExpectedPipelineStages(g)[1];
    assert.equal(rag.outputs_preview.p75_resolution_hours, null);
    assert.equal(rag.outputs_preview.p75_sample_count, 0);
    assert.equal(evaluateProactiveSlaRisk({
      grievance: g, category: undefined, effectiveNowIso: g.submitted_at, p75Hours: 48,
    }), null);
    g.copilot_draft = null;
    assert.deepEqual(advanceDemoClockAndEvaluateSla(store, 17).alerts, []);
    const warning = advanceDemoClockAndEvaluateSla(store, 18).alerts[0]!;
    assert.equal(warning.alert_type, 'PROACTIVE_SLA_RISK');
    assert.equal(warning.predicted_hours, 0);
    assert.equal(warning.sla_hours, 24);
    assert.match(warning.evidence_summary, /75%.*P75 unavailable/);
    assert.equal(store.outbox.find(m => m.payload.alert_id === warning.alert_id)?.payload.predicted_p75_hours, null);
    const breach = advanceDemoClockAndEvaluateSla(store, 24).alerts[0]!;
    assert.equal(breach.alert_type, 'SLA_BREACHED');
    assert.equal(breach.predicted_hours, 0);
    assert.match(breach.evidence_summary, /24\.0h elapsed/);
    assert.equal(store.outbox.find(m => m.payload.alert_id === breach.alert_id)?.payload.predicted_p75_hours, null);
  }));

test('an unclassified intake keeps the default SLA without borrowing a district forecast', () =>
  persistence.runInSandbox(async () => {
    const store = storeWithHistory([]);
    const g = await submit(store, null);
    assert.equal(Date.parse(g.due_at) - Date.parse(g.submitted_at), 5 * 86400000);
    assert.equal(g.copilot_draft?.p75_resolution_hours, 0);
    assert.equal(g.expected_pipeline?.[1].outputs_preview.p75_resolution_hours, null);
    assert.equal(store.alerts.size, 0);
  }));

test('measured 48h and 72h percentiles survive intake, public traces and conditional forecasting', () =>
  persistence.runInSandbox(async () => {
    const store = storeWithHistory([72, 12, 48, 4, 8, null]);
    const g = await submit(store, 'C001');
    assert.equal(g.copilot_draft?.p75_resolution_hours, 48);
    assert.equal(g.expected_pipeline?.[1].outputs_preview.p75_resolution_hours, 48);
    assert.equal(g.expected_pipeline?.[1].outputs_preview.p75_sample_count, 5);
    assert.equal(store.getBottlenecksAndHotspots().bottlenecks.find(b => b.department_id === 'D001')?.p75_hours, 48);
    assert.equal(store.alerts.get(`ALT-${g.id}-RISK`)?.predicted_hours, 48);
    const warning = advanceDemoClockAndEvaluateSla(store, 12).alerts[0]!;
    assert.equal(warning.predicted_hours, 72);
    assert.match(warning.evidence_summary, /72h total.*60\.0h remaining/);
    assert.equal(store.outbox.find(m => m.payload.alert_id === warning.alert_id)?.payload.predicted_p75_hours, 72);
    assert.deepEqual(store.getHistoricalDurations('C001'), [72, 12, 48, 4, 8]);
  }));
