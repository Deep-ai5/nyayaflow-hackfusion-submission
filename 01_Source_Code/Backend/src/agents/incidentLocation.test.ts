import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { computeIncidentCompositeScore } from './incidentAndSla.ts';

const report = {
  semanticSimilarity: 1,
  submittedAtA: '2026-11-17T10:00:00Z', submittedAtB: '2026-11-17T10:00:00Z',
  talukaA: 'Nanded', talukaB: ' nAnDeD ', localityA: 'Market Road', localityB: ' market road ',
};

test('matching placeholders never supply taluka or locality evidence', () => {
  for (const missing of [' ', ' Unspecified ', 'UNSPECIFIED LOCALITY', 'unknown', 'N/A', 'none', 'null', 'withheld', 'general']) {
    const score = computeIncidentCompositeScore({ ...report, talukaA: missing, talukaB: missing });
    assert.equal(score.geo, 0, missing);
    assert.equal(score.composite, 0.7);
    assert.equal(score.meetsLinkThreshold, false);
    assert.equal(score.meetsReviewThreshold, true);
    const sameTaluka = computeIncidentCompositeScore({ ...report, localityA: missing, localityB: missing });
    assert.equal(sameTaluka.geo, 0.5, missing);
  }
  assert.equal(computeIncidentCompositeScore(report).geo, 1);
  assert.equal(computeIncidentCompositeScore({ ...report, localityB: 'Station Road' }).geo, 0.5);
});

test('duplicate advisories require an explicit taluka to match a Nanded report', async t => {
  const env = process.env;
  process.env = { NODE_ENV: 'test', NYAYAFLOW_PERSISTENCE: 'memory', NYAYAFLOW_AUTH_REQUIRED: 'false' };
  t.after(() => { process.env = env; });
  const loopback = globalThis.fetch;
  const outbound = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected outbound request'));
  t.after(() => assert.equal(outbound.mock.callCount(), 0));
  const { runGrievancePipeline } = await import('./pipeline.ts');
  const { globalStore } = await import('../db/store.ts');
  const { createApiRouter } = await import('../routes.ts');
  const text = 'Potholes on Market Road near the clock tower';
  const ticket = await runGrievancePipeline(globalStore, {
    original_text: text, normalized_english_query: text, language: 'en', category_id: 'C001',
    taluka: 'Nanded', locality: 'Market Road', urgency: 'Medium', sentiment: 'Neutral', confidence: 0.96,
  });
  const server = express().use(express.json()).use('/api/v1', createApiRouter()).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');

  for (const path of ['intelligence/duplicates', 'tools/execute']) {
    for (const taluka of [undefined, 'Nanded']) {
      const args = { text, locality: ticket.locality, taluka };
      const body = path === 'tools/execute' ? { tool_name: 'detect_duplicate_incidents', arguments: args } : args;
      const res: Response = await loopback(`http://127.0.0.1:${addr.port}/api/v1/${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error',
      });
      assert.equal(res.status, 200, path);
      const data = await res.json();
      const candidates = (data.result ?? data).candidates;
      const match = candidates.find((c: { grievance_id: string }) => c.grievance_id === ticket.id);
      assert.ok(match, path);
      assert.equal(match.geo, taluka ? 1 : 0, path);
      assert.equal(match.meetsLinkThreshold, !!taluka, path);
    }
  }
});
