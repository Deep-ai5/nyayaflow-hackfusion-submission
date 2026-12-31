import type { ExternalWebhookReceipt, WebhookBridgeConfig } from '../../../Other_Files/shared/types.ts';
import { redactPiiText } from './redactor.ts';

export interface WebhookValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  host?: string;
  reason?: string;
}

const PRIVATE_IPV4_PATTERNS = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
];

/**
 * SSRF-guarded URL validator for opt-in user test webhooks (n8n, Zapier, webhook.site).
 * Strictly enforces HTTPS and blocks loopback, private LAN, cloud metadata, and .invalid hosts.
 */
export function validateTestWebhookUrl(rawUrl: string): WebhookValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Webhook URL cannot be empty.' };
  }
  if (trimmed.length > 512) {
    return { valid: false, reason: 'Webhook URL exceeds 512 character safety limit.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Enter a valid HTTPS URL (e.g. https://webhook.site/...).' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      reason: 'Only HTTPS webhook targets are permitted (plain HTTP is blocked).',
    };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Embedded credentials in webhook URL are not permitted.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.invalid') ||
    host.endsWith('.localhost') ||
    host === 'metadata.google.internal'
  ) {
    return {
      valid: false,
      reason: `Host "${host}" is blocked by SSRF & synthetic-contact firewall policy.`,
    };
  }

  if (PRIVATE_IPV4_PATTERNS.some((re) => re.test(host))) {
    return {
      valid: false,
      reason: `Private/loopback IP "${host}" is blocked by SSRF firewall policy.`,
    };
  }

  if (host.startsWith('[') && (/^\[fe80:/i.test(host) || /^\[f[cd]/i.test(host))) {
    return {
      valid: false,
      reason: `Private IPv6 address "${host}" is blocked by SSRF firewall policy.`,
    };
  }

  if (!host.includes('.')) {
    return { valid: false, reason: 'Webhook hostname must be a public domain.' };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    host,
  };
}

function sanitizePayloadDeep(value: unknown): unknown {
  if (typeof value === 'string') return redactPiiText(value);
  if (Array.isArray(value)) return value.map((v) => sanitizePayloadDeep(v));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'citizen_name' || k === 'citizen_contact' || k === 'phone' || k === 'email') {
        out[k] = '[REDACTED_BY_CONTROL_PLANE]';
      } else {
        out[k] = sanitizePayloadDeep(v);
      }
    }
    return out;
  }
  return value;
}

export async function dispatchToOptInWebhook(
  config: WebhookBridgeConfig,
  payload: Record<string, unknown>
): Promise<ExternalWebhookReceipt | null> {
  if (!config.enabled || !config.target_url) return null;

  const check = validateTestWebhookUrl(config.target_url);
  if (!check.valid || !check.normalizedUrl || !check.host) {
    return {
      target_host: 'blocked',
      http_status: null,
      latency_ms: 0,
      ok: false,
      dispatched_at: new Date().toISOString(),
      error: check.reason || 'Blocked by webhook validation.',
    };
  }

  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const safeBody = {
      source: 'NyayaFlow',
      privacy_mode: 'PII_REDACTED',
      dispatched_at: new Date().toISOString(),
      payload: sanitizePayloadDeep(payload),
    };
    const resp = await fetch(check.normalizedUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'NyayaFlow-ControlPlane/3.0',
      },
      body: JSON.stringify(safeBody),
      signal: controller.signal,
    });
    const latencyMs = Number(Math.max(1, performance.now() - startedAt).toFixed(1));
    config.last_delivery_status = resp.status;
    config.last_delivery_at = new Date().toISOString();
    config.last_latency_ms = latencyMs;
    config.last_error = resp.ok ? null : `HTTP ${resp.status}`;

    return {
      target_host: check.host,
      http_status: resp.status,
      latency_ms: latencyMs,
      ok: resp.ok,
      dispatched_at: config.last_delivery_at,
      ...(resp.ok ? {} : { error: `Upstream responded HTTP ${resp.status}` }),
    };
  } catch (err) {
    const latencyMs = Number(Math.max(1, performance.now() - startedAt).toFixed(1));
    const msg = err instanceof Error ? err.message : 'Webhook request failed';
    config.last_delivery_status = null;
    config.last_delivery_at = new Date().toISOString();
    config.last_latency_ms = latencyMs;
    config.last_error = msg;
    return {
      target_host: check.host,
      http_status: null,
      latency_ms: latencyMs,
      ok: false,
      dispatched_at: config.last_delivery_at,
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}
