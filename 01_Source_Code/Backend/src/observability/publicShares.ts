import { buildPublicTraceUrl, DEFAULT_PUBLIC_ORIGIN, normalizePublicOrigin, publicLangfuseUrl, publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl.ts';
import type { ExternalPlatformExportStatus, ExternalTraceLinks } from '../../../Other_Files/shared/types.ts';
import { publicPortalOrigin, verifyPublicTrail } from './publicTrail.ts';

type Owner = { traceId: string; grievanceId: string };
type Provider = 'langfuse' | 'langsmith';

// Only retain the two public identifiers, never the provider's payload or errors.
const cache = new Map<string, { owner: Owner | null; expires: number }>();
const pending = new Map<string, Promise<Owner | null>>();
const maxBytes = 64 * 1024;

async function anonymousJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(3000),
  });
  if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
      Number(response.headers.get('content-length')) > maxBytes || !response.body) {
    await response.body?.cancel();
    return null;
  }
  // Content-Length may be absent or describe compressed data.
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(maxBytes);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, size);
    size += value.byteLength;
  }
  return JSON.parse(bytes.toString('utf8', 0, size));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function langfuseField(value: unknown) {
  return record(typeof value === 'string' ? JSON.parse(value) : value);
}

function ownerOf(input: unknown, metadata: unknown): Owner | null {
  const { grievance_id: grievanceId } = record(input);
  const { nyayaflow_trace_id: traceId, privacy_mode, identity_hiding, sensitive } = record(metadata);
  if (privacy_mode !== 'PII_REDACTED_COARSE_GEO_ONLY' || identity_hiding || sensitive) return null;
  if (typeof traceId !== 'string' || !/^[\w:-]{1,128}$/.test(traceId) ||
      typeof grievanceId !== 'string' || !/^[\w:-]{1,128}$/.test(grievanceId)) return null;
  return { traceId, grievanceId };
}

async function readOwner(provider: Provider, url: string): Promise<Owner | null> {
  const { origin, pathname } = new URL(url);
  if (provider === 'langsmith') {
    const token = pathname.split('/')[2];
    const run = record(await anonymousJson(`https://api.smith.langchain.com/api/v1/public/${token}/run`));
    return ownerOf(run.inputs, record(run.extra).metadata);
  }

  // The Langfuse page itself returns a loading shell. Its read query checks anonymous access.
  const [, , projectId, , traceId] = pathname.split('/');
  const input = encodeURIComponent(JSON.stringify({ json: { projectId, traceId } }));
  const response = record(await anonymousJson(`${origin}/api/trpc/traces.byId?input=${input}`));
  const data = record(record(response.result).data);
  const trace = record(data.json);
  if (trace.public !== true || trace.projectId !== projectId || trace.id !== traceId) return null;
  const metadata = langfuseField(trace.metadata);
  // Legacy ingestion used the NyayaFlow trace ID directly, before the OTLP exporter.
  if (traceId.startsWith('TRC-')) {
    if (metadata.nyayaflow_trace_id !== undefined && metadata.nyayaflow_trace_id !== traceId) return null;
    metadata.nyayaflow_trace_id = traceId;
  }
  return ownerOf(langfuseField(trace.input), metadata);
}

async function lookup(url: string, read: () => Promise<Owner | null>): Promise<Owner | null> {
  const entry = cache.get(url);
  if (entry && entry.expires > Date.now()) return entry.owner;
  cache.delete(url);
  const active = pending.get(url);
  if (active) return active;
  if (pending.size >= 12) return null;

  const request = read().catch(() => null);
  pending.set(url, request);
  try {
    const owner = await request;
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(url, { owner, expires: Date.now() + (owner ? 60_000 : 10_000) });
    return owner;
  } finally {
    pending.delete(url);
  }
}

// A different deployment can serve the app shell but have a separate case database.
// Use only server configuration for outbound reads, never an incoming Host or client URL.
export async function verifiedAuditUrl(traceId: string, grievanceId: string, exported: boolean, env = process.env) {
  const configured = publicPortalOrigin(env);
  const app = normalizePublicOrigin(env.APP_URL);
  // Keep isolated, unconfigured local cases offline. AI Studio's shared preview
  // may require sign-in even when the published NyayaFlow site has the case.
  const origins = configured ? [configured] : [app];
  if (!configured && (!app || app.startsWith('https://ais-pre-')) && (env.K_SERVICE || exported)) {
    origins.push(DEFAULT_PUBLIC_ORIGIN);
  }
  for (const origin of origins) {
    if (!origin) continue;
    const url = buildPublicTraceUrl(traceId, { explicitPublicUrl: origin });
    const owner = await lookup(url, async () => {
      const trail = await verifyPublicTrail({ traceId, grievanceId }, { PUBLIC_APP_URL: origin });
      return trail ? { traceId: trail.traceId, grievanceId: trail.grievanceId } : null;
    });
    if (owner?.traceId === traceId && owner.grievanceId === grievanceId) return url;
  }
  return null;
}

/** Call only for cases eligible for public export. Always recheck ownership, including on cache hits. */
export async function verifiedPublicShares(
  links: ExternalTraceLinks, traceId: string, grievanceId: string
): Promise<ExternalTraceLinks> {
  async function project(provider: Provider): Promise<ExternalPlatformExportStatus> {
    const source = links[provider];
    if (source?.configured !== true) return { configured: false, status: 'SKIPPED_NOT_CONFIGURED', trace_url: null };
    if (source.status !== 'EXPORTED') {
      return { configured: true, status: source.status === 'PENDING' ? 'PENDING' : 'ERROR', trace_url: null };
    }
    const url = provider === 'langsmith' ? publicLangsmithUrl(source.trace_url) : publicLangfuseUrl(source.trace_url);
    const owner = url && traceId && grievanceId ? await lookup(url, () => readOwner(provider, url)) : null;
    return {
      configured: true, status: 'EXPORTED',
      trace_url: owner && owner.traceId === traceId && owner.grievanceId === grievanceId ? url : null,
    };
  }

  const [langfuse, langsmith] = await Promise.all([project('langfuse'), project('langsmith')]);
  return { public_portal_url: `/traces/${encodeURIComponent(traceId)}`, langfuse, langsmith };
}
