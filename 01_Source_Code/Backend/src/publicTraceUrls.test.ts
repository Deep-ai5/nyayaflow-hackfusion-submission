import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPublicTraceUrl,
  normalizePublicOrigin,
  resolvePublicAppOrigin,
} from '../../Other_Files/shared/publicUrl.ts';
import {
  buildLangfuseTraceUrl,
  buildLangsmithRunPayloads,
  needsExternalTraceSync,
} from './observability/traceExporter.ts';
import type { Grievance, ObservabilityPlatformStatus } from '../../Other_Files/shared/types.ts';

test('normalizePublicOrigin rewrites private ais-dev-* hosts to public ais-pre-* hosts, rejects railway.app, and ignores MY_APP_URL', () => {
  assert.equal(
    normalizePublicOrigin('https://ais-dev-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app/'),
    'https://ais-pre-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app'
  );
  assert.equal(
    normalizePublicOrigin('http://ais-dev-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app/'),
    'https://ais-pre-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app'
  );
  assert.equal(
    normalizePublicOrigin('https://ais-pre-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app'),
    'https://ais-pre-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app'
  );
  assert.equal(normalizePublicOrigin('https://nyayaflow-prod.up.railway.app'), null);
  assert.equal(normalizePublicOrigin('https://nyayaflow.railway.app/traces'), null);
  assert.equal(normalizePublicOrigin('https://MY_APP_URL'), null);
  assert.equal(normalizePublicOrigin(''), null);
});

test('buildPublicTraceUrl produces public ais-pre trace links across request origins and never falls back to Railway', () => {
  const url = buildPublicTraceUrl('TRC-a8464a7f68', {
    explicitPublicUrl: 'https://legacy-demo.up.railway.app',
    appUrl: 'MY_APP_URL',
    requestOrigin: 'https://ais-dev-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app',
  });
  assert.equal(
    url,
    'https://ais-pre-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app/traces/TRC-a8464a7f68'
  );

  const localFallback = resolvePublicAppOrigin({
    explicitPublicUrl: 'MY_APP_URL',
    requestOrigin: 'http://127.0.0.1:3000',
  });
  assert.equal(localFallback, 'https://nyayaflow.cloud.run');
});

test('preview and private origins never become shareable trace links', () => {
  for (const host of ['localhost:3000', 'localhost.', 'preview.localhost', '127.0.0.1:3040', '[::1]',
    '10.0.0.8', 'app.internal', 'machine.local', 'aistudio.google.com', 'smith.langchain.com']) {
    const url = `https://${host}`;
    assert.equal(normalizePublicOrigin(url), null);
    assert.equal(buildPublicTraceUrl('TRC-case', {
      explicitPublicUrl: url, appUrl: url, requestOrigin: url, browserOrigin: url,
    }), 'https://nyayaflow.cloud.run/traces/TRC-case');
  }
  assert.equal(resolvePublicAppOrigin({ requestOrigin: 'https://proxy.example.com' }), 'https://nyayaflow.cloud.run');
  assert.equal(buildPublicTraceUrl('TRC/a', {
    explicitPublicUrl: 'https://portal.example.org/', appUrl: 'https://ais-dev-demo.run.app',
  }), 'https://portal.example.org/traces/TRC%2Fa');
});

test('buildLangfuseTraceUrl formats project-scoped Langfuse trace URLs without returning /trace/ 500 path', () => {
  const url = buildLangfuseTraceUrl(
    'https://cloud.langfuse.com/',
    '16a01d91da3e8a85f8a12fbc89a49b91',
    'cm9abc123project'
  );
  assert.equal(
    url,
    'https://cloud.langfuse.com/project/cm9abc123project/traces/16a01d91da3e8a85f8a12fbc89a49b91'
  );
  assert.ok(!url.includes('/trace/16a'));
});

test('buildLangsmithRunPayloads uses deterministic UUIDs per trace_id so re-sync never duplicates runs', () => {
  const grievance = {
    id: 'GRV-2026-9991',
    trace_id: 'TRC-a8464a7f68',
    submitted_at: '2026-12-21T03:00:00.000Z',
    language: 'mr',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    ai_summary: 'Streetlights non-functional',
    status: 'RESOLVED',
    policy_decision: 'ALLOW',
    policy_rule_id: 'RULE_ROUTINE_AUTO_RESOLVE',
    priority_band: 'P3',
    ai_auto_closed: true,
    category_id: 'C009',
    sensitive: false,
    identity_hiding: false,
    confidence: 0.94,
  } as unknown as Grievance;

  const first = buildLangsmithRunPayloads(grievance, [], 'nyayaflow-hackfusion');
  const second = buildLangsmithRunPayloads(grievance, [], 'nyayaflow-hackfusion');

  assert.equal(first.rootRunId, second.rootRunId);
  assert.match(
    first.rootRunId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
});

test('needsExternalTraceSync flags broken or non-public links and clears when both project/public links are set', () => {
  const obs: ObservabilityPlatformStatus = {
    public_portal_enabled: true,
    langfuse_configured: true,
    langfuse_host: 'https://cloud.langfuse.com',
    langsmith_configured: true,
    langsmith_project: 'nyayaflow-hackfusion',
    embedding_engine: 'tfidf-fallback',
    embedding_model: 'tfidf-cosine-v1',
    cached_dense_vectors: 0,
  };

  const broken = {
    trace_id: 'TRC-broken',
    external_traces: {
      public_portal_url: '/traces/TRC-broken',
      langfuse: {
        configured: true,
        status: 'EXPORTED',
        trace_url: 'https://cloud.langfuse.com/trace/abc',
      },
      langsmith: {
        configured: true,
        status: 'EXPORTED',
        trace_url: 'https://smith.langchain.com/o/default/projects/p/nyayaflow/r/123',
      },
    },
  } as unknown as Grievance;

  assert.equal(needsExternalTraceSync(broken, obs), true);

  const healthy = {
    trace_id: 'TRC-healthy',
    external_traces: {
      public_portal_url: 'https://ais-pre-test.run.app/traces/TRC-healthy',
      langfuse: {
        configured: true,
        status: 'EXPORTED',
        trace_url: 'https://cloud.langfuse.com/project/proj1/traces/abc',
      },
      langsmith: {
        configured: true,
        status: 'EXPORTED',
        trace_url: 'https://smith.langchain.com/public/tok123/r',
      },
    },
  } as unknown as Grievance;

  assert.equal(needsExternalTraceSync(healthy, obs), false);
});
