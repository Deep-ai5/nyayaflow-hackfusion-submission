import { buildPublicTraceUrl, normalizePublicOrigin, publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl.ts';

export interface TrailRequest {
  grievanceId: string;
  traceId?: string;
  identityHiding?: boolean;
  // Supplied by the case store, never by the alert request body.
  langsmithShare?: () => Promise<string | null>;
}

/** Outbound links must be usable outside the local network. Never infer them from a request Host or APP_URL. */
export function publicPortalOrigin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const raw of [env.PUBLIC_APP_URL, env.SHARED_APP_URL, env.VITE_PUBLIC_APP_URL]) {
    const origin = normalizePublicOrigin(raw);
    if (origin) return origin;
  }
}

async function anonymousJson(url: string) {
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(3500), headers: { Accept: 'application/json' },
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
  return response.json();
}

/** The public run uses a share token, not the NyayaFlow trace ID. Confirm both IDs before sending. */
export async function verifyPublicTrail(request: TrailRequest, env: NodeJS.ProcessEnv) {
  const { grievanceId, traceId, identityHiding, langsmithShare } = request;
  if (!traceId || !grievanceId || identityHiding || !/^[\w:-]+$/.test(traceId)) return null;
  const origin = publicPortalOrigin(env);
  if (origin) {
    const url = buildPublicTraceUrl(traceId, { explicitPublicUrl: origin });
    try {
      const trace = await anonymousJson(`${origin}/api/v1/traces/${encodeURIComponent(traceId)}`);
      if (trace?.trace_id === traceId && trace.privacy_mode === 'PII_REDACTED_COARSE_GEO_ONLY' &&
          trace.decision_evidence_record?.grievance_id === grievanceId && !trace.decision_evidence_record.injection_blocked) {
        const page = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(3500) });
        if (page.ok && page.headers.get('content-type')?.includes('text/html') && /id=["']root["']/.test(await page.text())) {
          return { url, traceId, grievanceId };
        }
      }
    } catch {
      // A login redirect or a different deployment must never replace this case's public share.
    }
  }
  try {
    const url = publicLangsmithUrl(await langsmithShare?.());
    if (!url) return null;
    const token = new URL(url).pathname.split('/')[2];
    const run = await anonymousJson(`https://api.smith.langchain.com/api/v1/public/${token}/run`);
    if (run?.inputs?.grievance_id === grievanceId && run.extra?.metadata?.nyayaflow_trace_id === traceId) {
      return { url, traceId, grievanceId };
    }
  } catch {
    // Unavailable or revoked shares are retryable. Never send a private fallback.
  }
  return null;
}
