import assert from 'node:assert/strict';
import test from 'node:test';
import { publicLangfuseUrl } from '../../../Other_Files/shared/publicUrl.ts';
import type { ExternalTraceLinks } from '../../../Other_Files/shared/types.ts';
import { verifiedAuditUrl, verifiedPublicShares } from './publicShares.ts';

const traceId = 'TRC-example';
const grievanceId = 'GRV-2026-1006';
const otelId = '0123456789abcdef0123456789abcdef';
const metadata = { nyayaflow_trace_id: traceId, privacy_mode: 'PII_REDACTED_COARSE_GEO_ONLY' };
const inputs = { grievance_id: grievanceId };
const run = { inputs, extra: { metadata } };

test('AI Studio checks the published case anonymously, retries after sync, and never substitutes another ticket', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const env = { APP_URL: 'https://localhost:3000', K_SERVICE: 'ais-dev-example' };
  const page = `https://nyayaflow.cloud.run/traces/${traceId}`;
  const api = `https://nyayaflow.cloud.run/api/v1/traces/${traceId}`;
  let published = false;
  const reads: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    reads.push(url);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    if (!published) return Response.json({}, { status: 404 });
    if (url === api) return Response.json({ trace_id: traceId, privacy_mode: metadata.privacy_mode, decision_evidence_record: inputs });
    return new Response('<div id="root"></div>', { headers: { 'content-type': 'text/html' } });
  });
  assert.equal(await verifiedAuditUrl(traceId, grievanceId, false, { APP_URL: env.APP_URL }), null);
  assert.deepEqual(reads, []);
  assert.equal(await verifiedAuditUrl(traceId, grievanceId, false, env), null);
  published = true;
  now += 11000;
  assert.equal(await verifiedAuditUrl(traceId, grievanceId, false, env), page);
  assert.equal(await verifiedAuditUrl(traceId, 'GRV-other', false, env), null);
  assert.deepEqual(reads, [api, api, page]);
});

function links(key: string): ExternalTraceLinks {
  const exported = { configured: true, status: 'EXPORTED', error: 'private detail' } as const;
  return {
    public_portal_url: 'https://private.example/dashboard',
    langfuse: { ...exported, trace_url: `https://cloud.langfuse.com/project/${key}/traces/${otelId}` },
    langsmith: { ...exported, trace_url: `https://smith.langchain.com/public/${key}/r` },
  };
}

function trace(projectId: string, overrides: Record<string, unknown> = {}) {
  const json = {
    projectId, id: otelId, public: true, input: JSON.stringify(inputs), metadata: JSON.stringify(metadata), ...overrides,
  };
  return Response.json({ result: { data: { json } } });
}

test('Langfuse only accepts exact HTTPS cloud trace routes', () => {
  const url = links('sample').langfuse.trace_url!;
  for (const valid of [url, url.replace('cloud.', 'us.cloud.'), url.replace(otelId, traceId)]) {
    assert.equal(publicLangfuseUrl(valid), valid);
  }
  for (const invalid of [null, undefined, '', `${url}/`, `${url}?token=1`, `${url}#anchor`,
    url.replace('https:', 'http:'), url.replace('cloud.', 'user@cloud.'), url.replace('cloud.', 'eu.cloud.'),
    url.replace('.com', '.com:443'), url.replace('.com', '.com.example'), url.replace('sample', '..'),
    url.replace('sample', 'a%2Fb'), url.replace('/project/sample', ''), url.replace(otelId, 'dashboard')]) {
    assert.equal(publicLangfuseUrl(invalid), null);
  }
});

test('anonymous reads are shared, while both IDs are checked independently for every caller', async t => {
  const source = links('owned');
  const calls: [string, RequestInit][] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    return url.includes('langfuse.com') ? trace('owned') : Response.json(run);
  });
  const [verified, wrongTrace, wrongCase] = await Promise.all([
    verifiedPublicShares(source, traceId, grievanceId),
    verifiedPublicShares(source, 'TRC-other', grievanceId),
    verifiedPublicShares(source, traceId, 'GRV-other'),
  ]);
  assert.deepEqual(verified, {
    public_portal_url: `/traces/${traceId}`,
    langfuse: { configured: true, status: 'EXPORTED', trace_url: source.langfuse.trace_url },
    langsmith: { configured: true, status: 'EXPORTED', trace_url: source.langsmith.trace_url },
  });
  for (const other of [wrongTrace, wrongCase, await verifiedPublicShares(source, traceId, 'GRV-other')]) {
    assert.equal(other.langsmith.trace_url, null);
    assert.equal(other.langfuse.trace_url, null);
  }
  assert.deepEqual(source, links('owned'));
  assert.equal(calls.length, 2);
  for (const [url, init] of calls) {
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(init.headers, { Accept: 'application/json' });
    assert.equal(init.body, undefined);
    const endpoint = new URL(url);
    if (endpoint.hostname === 'cloud.langfuse.com') {
      assert.equal(endpoint.pathname, '/api/trpc/traces.byId');
      assert.deepEqual(JSON.parse(endpoint.searchParams.get('input')!), { json: { projectId: 'owned', traceId: otelId } });
    } else assert.equal(url, 'https://api.smith.langchain.com/api/v1/public/owned/run');
  }
});

test('malformed, private, mismatched and unredacted shares are withheld', async t => {
  const cases = [
    [{ public: false }, { ...metadata, sensitive: true }],
    [{ projectId: 'elsewhere' }, { ...metadata, identity_hiding: true }],
    [{ id: 'other' }, { ...metadata, privacy_mode: 'unknown' }],
    [{ metadata: '{}' }, {}],
    [{ input: '{' }, { ...metadata, nyayaflow_trace_id: 'TRC-other' }],
  ] as const;
  let i = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => url.includes('langfuse.com')
    ? trace(`bad${i}`, cases[i][0]) : Response.json({ inputs, extra: { metadata: cases[i][1] } }));
  for (; i < cases.length; i++) {
    const result = await verifiedPublicShares(links(`bad${i}`), traceId, grievanceId);
    assert.equal(result.langfuse.trace_url, null);
    assert.equal(result.langsmith.trace_url, null);
  }
});

test('private dashboards and stale URLs on pending, failed or disabled exports never cause reads', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'));
  const source = links('private');
  source.langsmith.trace_url = 'https://smith.langchain.com/o/private/projects/p/1/r/123';
  source.langfuse.trace_url = 'https://cloud.langfuse.com/project/private';
  const stale = links('pending');
  stale.langfuse.status = 'PENDING';
  stale.langsmith.status = 'ERROR';
  const disabled = links('disabled');
  disabled.langfuse.configured = disabled.langsmith.configured = false;
  for (const candidate of [source, stale, disabled]) {
    const result = await verifiedPublicShares(candidate, traceId, grievanceId);
    assert.doesNotMatch(JSON.stringify(result), /private|https|detail/);
  }
  assert.equal(network.mock.callCount(), 0);
});

test('timeouts, HTML, oversized responses and HTTP errors fail closed independently', async t => {
  const failures = [
    () => { throw new DOMException('timeout', 'TimeoutError'); },
    () => new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }),
    () => Response.json({ ...run, padding: 'x'.repeat(65536) }),
    () => Response.json(run, { status: 403 }),
  ];
  let i = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => url.includes('langfuse.com') ? trace(`fail${i}`) : failures[i]());
  for (; i < failures.length; i++) {
    const source = links(`fail${i}`);
    const result = await verifiedPublicShares(source, traceId, grievanceId);
    assert.equal(result.langfuse.trace_url, source.langfuse.trace_url);
    assert.equal(result.langsmith.trace_url, null);
  }
});

test('a revoked share disappears after expiry and a negative check is retried sooner', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let shared = true;
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json(run, { status: shared ? 200 : 404 }));
  const source = links('expires');
  source.langfuse.trace_url = null;
  const check = async () => (await verifiedPublicShares(source, traceId, grievanceId)).langsmith.trace_url;
  assert.ok(await check());
  shared = false;
  now += 60_001;
  assert.equal(await check(), null);
  shared = true;
  assert.equal(await check(), null);
  now += 10_001;
  assert.ok(await check());
  assert.equal(network.mock.callCount(), 3);
});

test('a burst of distinct shares is bounded and skipped checks can retry', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json(run));
  const sources = Array.from({ length: 20 }, (_, i) => links(`burst${i}`));
  for (const source of sources) source.langfuse.trace_url = null;
  const results = await Promise.all(sources.map(source => verifiedPublicShares(source, traceId, grievanceId)));
  assert.equal(network.mock.callCount(), 12);
  assert.equal(results[19].langsmith.trace_url, null);
  assert.ok((await verifiedPublicShares(sources[19], traceId, grievanceId)).langsmith.trace_url);
});
