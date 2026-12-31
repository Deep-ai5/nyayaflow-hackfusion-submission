// The preview proxy can present itself as https://localhost:3000 even in AI Studio.
export const DEFAULT_PUBLIC_ORIGIN = 'https://nyayaflow.cloud.run';

export function isLegacyOrBlockedHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.+$/, '');
  return !lower.includes('.') || /^[\d.]+$/.test(lower) || lower.includes(':') ||
    /\.(localhost|local|internal|invalid)$/.test(lower) ||
    /(^|\.)(railway\.(app|com|internal|dev)|langchain\.com|langfuse\.com|aistudio\.google\.com)$/.test(lower);
}

export function normalizePublicOrigin(rawOrigin?: string | null): string | null {
  const trimmed = (rawOrigin ?? '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.includes('MY_APP_URL') || !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || isLegacyOrBlockedHost(parsed.hostname)) {
      return null;
    }
    if (parsed.hostname.startsWith('ais-dev-') && parsed.hostname.endsWith('.run.app')) {
      parsed.hostname = `ais-pre-${parsed.hostname.slice('ais-dev-'.length)}`;
    }
    if (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.cloud.run')) {
      parsed.protocol = 'https:';
    }
    return parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** Only LangSmith's public run route is shareable. Workspace and project links require a session. */
export function publicLangsmithUrl(value?: string | null): string | null {
  return typeof value === 'string' && /^https:\/\/smith\.langchain\.com\/public\/[\w-]{1,128}\/r$/.test(value) ? value : null;
}

/** A candidate trace URL only. Langfuse uses this route for both public and private traces. */
export function publicLangfuseUrl(value?: string | null): string | null {
  return typeof value === 'string' &&
    /^https:\/\/(?:us\.)?cloud\.langfuse\.com\/project\/[\w-]{1,128}\/traces\/(?:[a-f0-9]{32}|TRC-[\w-]{1,124})$/.test(value)
    ? value : null;
}

export function resolvePublicAppOrigin(options?: {
  explicitPublicUrl?: string | null;
  appUrl?: string | null;
  requestOrigin?: string | null;
  browserOrigin?: string | null;
}): string {
  const vitePublic =
    typeof import.meta !== 'undefined' &&
    typeof (import.meta as unknown as { env?: Record<string, string | undefined> }).env === 'object'
      ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env
          ?.VITE_PUBLIC_APP_URL
      : undefined;

  for (const candidate of [options?.explicitPublicUrl, vitePublic, options?.appUrl]) {
    const normalized = normalizePublicOrigin(candidate);
    if (normalized) return normalized;
  }
  // A proxy Host header is not configuration. Only infer known app origins.
  for (const candidate of [
    options?.requestOrigin,
    options?.browserOrigin,
    typeof window !== 'undefined' ? window.location.origin : null,
  ]) {
    const normalized = normalizePublicOrigin(candidate);
    if (normalized && (normalized === DEFAULT_PUBLIC_ORIGIN ||
        /^https:\/\/(?:ais-pre-|nyayaflow-)[a-z0-9-]+(?:\.[a-z0-9-]+)?\.run\.app$/.test(normalized))) return normalized;
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

/** In-app navigation stays with the case store, even for cases awaiting publication. */
export function tracePath(traceId?: string | null): string {
  return traceId ? `/traces/${encodeURIComponent(traceId)}` : '/traces';
}

export function buildPublicTraceUrl(
  traceId?: string | null,
  options?: {
    explicitPublicUrl?: string | null;
    appUrl?: string | null;
    requestOrigin?: string | null;
    browserOrigin?: string | null;
  }
): string {
  const origin = resolvePublicAppOrigin(options);
  return `${origin}${tracePath(traceId)}`;
}
