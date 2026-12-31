import { createHash } from 'node:crypto';
import https from 'node:https';
import type {
  ChannelDeliveryReceipt,
  NotificationChannelInfo,
  NotificationChannelsStatus,
  OutboxMessage,
} from '../../../Other_Files/shared/types.ts';
import { buildPublicTraceUrl } from '../../../Other_Files/shared/publicUrl.ts';
import { verifyPublicTrail, type TrailRequest } from '../observability/publicTrail.ts';
import { redactPiiText } from './redactor.ts';

export function httpsPostJsonIpv4(
  urlStr: string,
  bodyObj: Record<string, unknown>,
  timeoutMs = 8000,
  extraHeaders: Record<string, string> = {}
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const payload = JSON.stringify(bodyObj);
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        family: 4,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...extraHeaders,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf-8'),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`HTTPS request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function maskTarget(value: string | undefined): string | null {
  const clean = value?.trim();
  if (!clean) return null;
  if (clean.includes('@')) {
    const [user, domain] = clean.split('@');
    const prefix = user.length <= 2 ? `${user[0] ?? '*'}*` : `${user.slice(0, 2)}***`;
    return `${prefix}@${domain}`;
  }
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 3)}***${clean.slice(-3)}`;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isSyntheticOrBlockedAddress(target: string | undefined): boolean {
  const clean = (target ?? '').trim().toLowerCase();
  if (!clean) return true;
  if (clean.endsWith('.invalid') || clean.includes('.invalid>')) return true;
  if (clean.startsWith('mock-webhook-')) return true;
  return false;
}

export interface SafeNotificationPayload extends TrailRequest {
  eventTitle: string;
  departmentName?: string;
  status?: string;
  summary: string;
  requestOrigin?: string;
  channelHint?: string;
}

type VerifiedPublicTrail = Awaited<ReturnType<typeof verifyPublicTrail>>;

function isVerifiedPublicTrail(
  value: VerifiedPublicTrail | NodeJS.ProcessEnv
): value is NonNullable<VerifiedPublicTrail> {
  return (
    value !== null &&
    typeof value === 'object' &&
    'url' in value &&
    typeof value.url === 'string' &&
    'traceId' in value &&
    typeof value.traceId === 'string' &&
    'grievanceId' in value &&
    typeof value.grievanceId === 'string'
  );
}

// Keep pasted links out of both mail parts. Many mail clients also auto-link plain text.
function messageText(value: string) {
  return redactPiiText(value.replace(/(?:https?:\/\/|www\.|\b(?:[\w-]+\.)*(?:railway\.(?:app|com)|smith\.langchain\.com|langfuse\.com))[^\s<>]*/gi, '[link removed]'));
}

export function formatSafeNotificationMessage(
  params: SafeNotificationPayload,
  trailOrEnv: VerifiedPublicTrail | NodeJS.ProcessEnv = null,
): {
  subject: string;
  plainText: string;
  safeHtml: string;
} {
  const safeGrievanceId = messageText(params.grievanceId || 'SYSTEM');
  const safeEvent = messageText(params.eventTitle || 'Grievance Update').replace(/[\r\n]+/g, ' ');
  const safeDept = messageText(params.departmentName || 'Nanded District Control Plane');
  const safeStatus = messageText(params.status || 'RECORDED');
  const rawSummary = params.identityHiding
    ? 'Sensitive / identity-protected grievance routed to authorized human review. Open the protected officer queue to inspect.'
    : messageText(params.summary || 'Action recorded in NyayaFlow Control Plane.');

  const rawTraceLine = params.identityHiding
    ? null
    : isVerifiedPublicTrail(trailOrEnv)
    ? params.traceId === trailOrEnv.traceId && params.grievanceId === trailOrEnv.grievanceId
      ? trailOrEnv.url
      : null
    : trailOrEnv !== null
    ? buildPublicTraceUrl(params.traceId || null, {
        explicitPublicUrl: trailOrEnv.PUBLIC_APP_URL || trailOrEnv.SHARED_APP_URL,
        appUrl: trailOrEnv.APP_URL,
        requestOrigin: params.requestOrigin,
      })
    : null;
  const traceLine = rawTraceLine && /^https?:\/\//i.test(rawTraceLine) ? rawTraceLine : null;

  const subject = `[NyayaFlow] ${safeGrievanceId} · ${safeEvent}`;
  const lines = [
    'NyayaFlow — Nanded District Grievance Update',
    `Ticket: ${safeGrievanceId}`,
    `Event: ${safeEvent}`,
    `Department: ${safeDept}`,
    `Status: ${safeStatus}`,
    `Summary: ${rawSummary}`,
  ];
  if (traceLine) {
    lines.push(`Public audit trail (no sign-in): ${traceLine}`);
  }
  lines.push('Privacy: PII redacted by deterministic Control Plane.');

  const plainText = lines.join('\n');

  const safeHtml = `
<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;border:1px solid #e7e2da;border-radius:12px;background:#faf8f5;color:#1c1917;">
  <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#78716c;margin-bottom:6px;">NyayaFlow · Nanded District Control Plane</div>
  <h2 style="margin:0 0 12px 0;font-size:18px;color:#0c0a09;">${escapeHtml(safeGrievanceId)} — ${escapeHtml(safeEvent)}</h2>
  <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:14px;">
    <tr><td style="padding:4px 0;color:#57534e;width:110px;">Department</td><td style="padding:4px 0;font-weight:600;">${escapeHtml(safeDept)}</td></tr>
    <tr><td style="padding:4px 0;color:#57534e;">Status</td><td style="padding:4px 0;font-weight:600;">${escapeHtml(safeStatus)}</td></tr>
  </table>
  <p style="margin:0 0 14px 0;padding:12px;background:#ffffff;border:1px solid #e7e2da;border-radius:8px;font-size:13px;line-height:1.5;">${escapeHtml(rawSummary)}</p>
  ${
    traceLine
      ? `<p style="margin:0 0 12px 0;"><a href="${escapeHtml(traceLine)}" style="display:inline-block;padding:8px 14px;background:#1c1917;color:#ffffff;text-decoration:none;border-radius:999px;font-size:12px;font-weight:600;">Open public audit trail</a> · No sign-in required</p>`
      : ''
  }
  <div style="font-size:11px;color:#78716c;border-top:1px solid #e7e2da;padding-top:10px;">NyayaFlow · Personal contact details redacted</div>
</div>`.trim();

  return { subject, plainText, safeHtml };
}

function validInbox(value: string | undefined): value is string {
  return !!value && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value) && !isSyntheticOrBlockedAddress(value);
}

// Only use addresses supplied by the operator. Never use the login service's
// built-in account, a request parameter or a case contact as a fallback.
function operatorInbox(env: NodeJS.ProcessEnv) {
  return env.NOTIFY_EMAIL_TO?.trim() || env.NYAYAFLOW_ADMIN_EMAIL?.trim();
}

// A production bot/inbox is an opt-in. A test runner must opt in separately,
// even if a production .env file was loaded into the process.
export function liveDeliveryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = env.NYAYAFLOW_ENABLE_LIVE_ALERTS?.trim().toLowerCase();
  if (setting && setting !== 'true') return false;
  const testOptIn = env.NYAYAFLOW_ENABLE_TEST_FANOUT === 'true';
  if (env.NODE_TEST_CONTEXT || env.NODE_ENV === 'test') return testOptIn;
  return setting === 'true' || env.NODE_ENV === 'production' || !!env.K_SERVICE || testOptIn;
}

export function receiptStatus(receipts: { ok: boolean }[]): OutboxMessage['delivery_status'] {
  if (!receipts.length) return 'RECORDED';
  if (receipts.every(r => r.ok)) return 'ACCEPTED';
  return receipts.some(r => r.ok) ? 'PARTIAL' : 'FAILED';
}

function validTelegramChat(value?: string): value is string {
  return !!value && /^(?:-?[1-9]\d*|@[a-zA-Z0-9_]+)$/.test(value);
}

function validWhatsAppNumber(value?: string): value is string {
  return !!value && /^(?:whatsapp:)?\+[1-9]\d{6,14}$/.test(value);
}

function destinationHash(scope: string, value: string): string {
  return createHash('sha256').update(`nyayaflow-destination:${scope}:${value}`).digest('hex');
}

/**
 * Stable, non-reversible snapshot of the currently configured destination for a
 * channel. Pending workflow alerts only deliver to the destination they were
 * planned for, even if server configuration changes while a retry is queued.
 */
export function channelDestinationFingerprint(
  channel: ChannelDeliveryReceipt['channel'],
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (channel === 'telegram') {
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = env.TELEGRAM_CHAT_ID?.trim();
    return token && validTelegramChat(chatId) ? destinationHash('telegram', chatId) : undefined;
  }
  if (channel === 'email') {
    const key = env.RESEND_API_KEY?.trim();
    const to = operatorInbox(env);
    const from = env.NOTIFY_EMAIL_FROM?.trim() || 'NyayaFlow <nyayaflow@vyroo.in>';
    return key && validInbox(to) ? destinationHash('email', `${to.toLowerCase()}|${from}`) : undefined;
  }
  const whatsapp = configuredWhatsApp(env);
  return whatsapp ? destinationHash('whatsapp', whatsapp.to.toLowerCase()) : undefined;
}

export function citizenSessionFingerprint(sessionId: string): string | undefined {
  return /^TG-[1-9]\d*$/.test(sessionId) ? destinationHash('citizen-telegram', sessionId) : undefined;
}

export function getNotificationChannelStatus(
  env: NodeJS.ProcessEnv = process.env,
  readOnly = false,
): NotificationChannelsStatus {
  const telegramToken = env.TELEGRAM_BOT_TOKEN?.trim();
  const telegramChatId = env.TELEGRAM_CHAT_ID?.trim();
  const telegramConfigured = !!telegramToken && validTelegramChat(telegramChatId);

  const resendKey = env.RESEND_API_KEY?.trim();
  const emailTo = operatorInbox(env);
  const emailFrom = env.NOTIFY_EMAIL_FROM?.trim() || 'NyayaFlow <nyayaflow@vyroo.in>';
  const emailConfigured = Boolean(resendKey && validInbox(emailTo));

  const whatsapp = configuredWhatsApp(env);

  const channels: NotificationChannelInfo[] = [
    {
      channel: 'telegram',
      label: 'Telegram Bot Alerts',
      configured: telegramConfigured,
      target_masked: telegramConfigured ? `chat:${maskTarget(telegramChatId)}` : null,
      env_vars: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'],
      missing_env_vars: [!telegramToken && 'TELEGRAM_BOT_TOKEN', !validTelegramChat(telegramChatId) && 'TELEGRAM_CHAT_ID'].filter(Boolean) as string[],
    },
    {
      channel: 'email',
      label: 'Email Alerts (Resend)',
      configured: emailConfigured,
      target_masked: emailConfigured
        ? `${maskTarget(emailTo)} (from ${emailFrom.replace(/^.*<([^>]+)>.*$/, '$1')})`
        : null,
      env_vars: ['RESEND_API_KEY', 'NOTIFY_EMAIL_TO', 'NOTIFY_EMAIL_FROM'],
      missing_env_vars: [!resendKey && 'RESEND_API_KEY', !validInbox(emailTo) && 'NOTIFY_EMAIL_TO'].filter(Boolean) as string[],
    },
    {
      channel: 'whatsapp',
      label: 'WhatsApp Alerts (Twilio)',
      configured: !!whatsapp,
      target_masked: whatsapp ? maskTarget(whatsapp.to) : null,
      env_vars: [
        'TWILIO_ACCOUNT_SID',
        'TWILIO_AUTH_TOKEN',
        'TWILIO_WHATSAPP_FROM',
        'TWILIO_WHATSAPP_TO',
      ],
      missing_env_vars: [
        !env.TWILIO_ACCOUNT_SID?.trim() && 'TWILIO_ACCOUNT_SID',
        !env.TWILIO_AUTH_TOKEN?.trim() && 'TWILIO_AUTH_TOKEN',
        !validWhatsAppNumber(env.TWILIO_WHATSAPP_FROM?.trim()) && 'TWILIO_WHATSAPP_FROM',
        !validWhatsAppNumber(env.TWILIO_WHATSAPP_TO?.trim()) && 'TWILIO_WHATSAPP_TO',
      ].filter(Boolean) as string[],
    },
  ];

  const configured = channels.some(c => c.configured);
  const enabled = !readOnly && liveDeliveryEnabled(env);
  return {
    any_live_configured: configured,
    live_delivery_enabled: enabled,
    manual_alerts_enabled: configured && enabled,
    disabled_reason: readOnly ? 'The desk is in read-only mode.'
      : !enabled ? 'External delivery is paused on this server.'
      : !configured ? 'Configure a Telegram chat, email inbox or WhatsApp number for the control room.' : undefined,
    channels,
    firewall_note:
      'Operator alerts use server-configured destinations. Protected cases stay internal and directory contacts are never messaged.',
  };
}

async function sendTelegram(
  token: string,
  chatId: string,
  plainText: string,
  replyMarkup?: Record<string, unknown>
): Promise<ChannelDeliveryReceipt> {
  const startedAt = performance.now();
  try {
    const resp = await httpsPostJsonIpv4(
      `https://api.telegram.org/bot${encodeURIComponent(token).replace('%3A', ':')}/sendMessage`,
      {
        chat_id: chatId,
        text: plainText.slice(0, 4000),
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      },
      8000
    );
    let apiOk = false;
    let apiError: string | undefined;
    try {
      const parsed = JSON.parse(resp.body) as { ok?: boolean; description?: string };
      apiOk = parsed.ok === true;
      if (!apiOk) apiError = redactPiiText(parsed.description?.slice(0, 180) || 'Telegram API rejected message');
    } catch {
      apiError = 'Invalid response from Telegram API';
    }
    const ok = resp.status >= 200 && resp.status < 300 && apiOk;
    const latencyMs = Number(Math.max(1, performance.now() - startedAt).toFixed(1));
    return {
      channel: 'telegram',
      ok,
      http_status: resp.status,
      latency_ms: latencyMs,
      target_masked: `chat:${maskTarget(chatId) ?? '***'}`,
      dispatched_at: new Date().toISOString(),
      ...(ok ? {} : { error: apiError || `Telegram API HTTP ${resp.status}` }),
    };
  } catch (err) {
    return {
      channel: 'telegram',
      ok: false,
      http_status: null,
      latency_ms: Number(Math.max(1, performance.now() - startedAt).toFixed(1)),
      target_masked: `chat:${maskTarget(chatId) ?? '***'}`,
      dispatched_at: new Date().toISOString(),
      error: err instanceof Error ? err.message : 'Telegram request failed',
    };
  }
}

async function sendResendEmail(
  apiKey: string,
  fromAddr: string,
  toAddr: string,
  formatted: ReturnType<typeof formatSafeNotificationMessage>,
  missingTrail: boolean,
): Promise<ChannelDeliveryReceipt> {
  if (missingTrail) {
    return {
      channel: 'email', ok: false, http_status: null, latency_ms: 0,
      target_masked: maskTarget(toAddr) ?? '***', dispatched_at: new Date().toISOString(),
      error: 'Email withheld: the public audit trail could not be verified for this case. Sync the trace and retry.',
    };
  }
  const startedAt = performance.now();
  try {
    const resp = await httpsPostJsonIpv4(
      'https://api.resend.com/emails',
      {
        from: fromAddr,
        to: [toAddr],
        subject: formatted.subject,
        text: formatted.plainText,
        html: formatted.safeHtml,
      },
      8000,
      {
        Authorization: `Bearer ${apiKey}`,
      }
    );
    const ok = resp.status >= 200 && resp.status < 300;
    const latencyMs = Number(Math.max(1, performance.now() - startedAt).toFixed(1));
    let errorDetail: string | undefined;
    if (!ok) {
      try {
        const parsed = JSON.parse(resp.body) as { message?: string; name?: string };
        errorDetail = parsed.message
          ? `Resend HTTP ${resp.status}: ${redactPiiText(parsed.message.slice(0, 180))}`
          : `Resend API HTTP ${resp.status}`;
      } catch {
        errorDetail = `Resend API HTTP ${resp.status}`;
      }
    }
    return {
      channel: 'email',
      ok,
      http_status: resp.status,
      latency_ms: latencyMs,
      target_masked: maskTarget(toAddr) ?? '***',
      dispatched_at: new Date().toISOString(),
      ...(errorDetail ? { error: errorDetail } : {}),
    };
  } catch (err) {
    return {
      channel: 'email',
      ok: false,
      http_status: null,
      latency_ms: Number(Math.max(1, performance.now() - startedAt).toFixed(1)),
      target_masked: maskTarget(toAddr) ?? '***',
      dispatched_at: new Date().toISOString(),
      error: err instanceof Error ? err.message : 'Email request failed',
    };
  }
}

function configuredWhatsApp(env: NodeJS.ProcessEnv) {
  const sid = env.TWILIO_ACCOUNT_SID?.trim();
  const token = env.TWILIO_AUTH_TOKEN?.trim();
  const from = env.TWILIO_WHATSAPP_FROM?.trim();
  const to = env.TWILIO_WHATSAPP_TO?.trim();
  if (sid && token && validWhatsAppNumber(from) && validWhatsAppNumber(to)) {
    return { to, send: (message: string) => sendTwilioWhatsApp(sid, token, from, to, message) };
  }
}

async function sendTwilioWhatsApp(
  sid: string,
  token: string,
  fromNumber: string,
  toNumber: string,
  plainText: string
): Promise<ChannelDeliveryReceipt> {
  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const normalizedFrom = fromNumber.startsWith('whatsapp:') ? fromNumber : `whatsapp:${fromNumber}`;
    const normalizedTo = toNumber.startsWith('whatsapp:') ? toNumber : `whatsapp:${toNumber}`;
    const form = new URLSearchParams({
      From: normalizedFrom,
      To: normalizedTo,
      Body: plainText.slice(0, 1500),
    });
    const basicAuth = Buffer.from(`${sid}:${token}`).toString('base64');
    const resp = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: controller.signal,
      }
    );
    const latencyMs = Number(Math.max(1, performance.now() - startedAt).toFixed(1));
    return {
      channel: 'whatsapp',
      ok: resp.ok,
      http_status: resp.status,
      latency_ms: latencyMs,
      target_masked: maskTarget(normalizedTo) ?? '***',
      dispatched_at: new Date().toISOString(),
      ...(resp.ok ? {} : { error: `Twilio API HTTP ${resp.status}` }),
    };
  } catch (err) {
    return {
      channel: 'whatsapp',
      ok: false,
      http_status: null,
      latency_ms: Number(Math.max(1, performance.now() - startedAt).toFixed(1)),
      target_masked: maskTarget(toNumber) ?? '***',
      dispatched_at: new Date().toISOString(),
      error: err instanceof Error ? err.message : 'Twilio WhatsApp request failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fans out PII-redacted notifications to any explicitly configured server-side
 * opt-in channels. Retries supply only the channels that still need delivery.
 */
export async function dispatchToConfiguredChannels(
  payload: SafeNotificationPayload,
  env: NodeJS.ProcessEnv = process.env,
  selected?: ChannelDeliveryReceipt['channel'][],
  canSend?: () => boolean | Promise<boolean>,
): Promise<ChannelDeliveryReceipt[]> {
  const status = getNotificationChannelStatus(env);
  if (!status.manual_alerts_enabled || payload.identityHiding) return [];
  const channels = status.channels.filter(c => c.configured && (!selected || selected.includes(c.channel))).map(c => c.channel);
  if (!channels.length) return [];
  const { receipts } = await dispatchManualAlert({
    ...payload, channels, subject: payload.eventTitle, message: payload.summary, canSend,
  }, env);
  return receipts;
}

export async function sendDirectTelegramMessage(
  chatId: string | number,
  plainText: string,
  replyMarkup?: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<ChannelDeliveryReceipt | null> {
  const telegramToken = env.TELEGRAM_BOT_TOKEN?.trim();
  const cleanChatId = String(chatId ?? '').trim();
  if (!liveDeliveryEnabled(env) || !telegramToken || !/^[1-9]\d*$/.test(cleanChatId)) {
    return null;
  }
  return sendTelegram(telegramToken, cleanChatId, redactPiiText(plainText), replyMarkup);
}

export interface ManualAlertRequest extends Omit<TrailRequest, 'grievanceId'> {
  channels: ChannelDeliveryReceipt['channel'][];
  subject?: string;
  message: string;
  grievanceId?: string;
  departmentName?: string;
  status?: string;
  requestOrigin?: string;
  overrideEmailTo?: string;
  extraTelegramChatId?: string;
  telegramAudience?: ChannelDeliveryReceipt['audience'];
  canSend?: () => boolean | Promise<boolean>;
}

export interface ManualAlertResult {
  receipts: ChannelDeliveryReceipt[];
  publicTrailUrl: string | null;
  formatted: {
    subject: string;
    plainText: string;
    safeHtml: string;
  };
}

/**
 * Dispatches an officer-authored manual alert to the selected operator channels.
 * Always enforces PII redaction, identity-hiding shield, and the .invalid contact firewall.
 */
export async function dispatchManualAlert(
  params: ManualAlertRequest,
  env: NodeJS.ProcessEnv = process.env
): Promise<ManualAlertResult> {
  const uniqueChannels = Array.from(new Set(params.channels));

  const payload: SafeNotificationPayload = {
    grievanceId: params.grievanceId || 'MANUAL-ALERT',
    eventTitle: redactPiiText(params.subject?.trim() || 'Manual Officer Alert'),
    departmentName: params.departmentName || 'Nanded District Control Plane',
    status: params.status || 'MANUAL_ALERT',
    summary: params.message.trim(),
    traceId: params.traceId,
    requestOrigin: params.requestOrigin,
    identityHiding: params.identityHiding,
    langsmithShare: params.langsmithShare,
  };
  const status = getNotificationChannelStatus(env);
  const trail = status.manual_alerts_enabled && uniqueChannels.some(key => status.channels.some(c => c.channel === key && c.configured))
    ? await verifyPublicTrail(payload, env) : null;
  const formatted = formatSafeNotificationMessage(payload, trail);

  const nowIso = new Date().toISOString();
  const tasks: Promise<ChannelDeliveryReceipt>[] = [];
  // Verification can take several seconds. Check case access and the desk again
  // immediately before making external requests.
  if ((status.any_live_configured && !liveDeliveryEnabled(env)) || params.identityHiding || await params.canSend?.() === false) {
    return { formatted, publicTrailUrl: null, receipts: uniqueChannels.map(channel => ({
      channel, ok: false, http_status: null, latency_ms: 0, target_masked: 'withheld', dispatched_at: nowIso,
      error: params.identityHiding ? 'Protected case: external delivery and public audit trail withheld.'
        : status.disabled_reason ?? 'Case or desk changed. Review the latest details before sending.',
    })) };
  }

  if (uniqueChannels.includes('telegram')) {
    const telegramToken = env.TELEGRAM_BOT_TOKEN?.trim();
    const operatorChatId = env.TELEGRAM_CHAT_ID?.trim() || '';
    const extraChatId = params.extraTelegramChatId?.trim() || '';
    if (telegramToken && validTelegramChat(operatorChatId)) {
      if (params.telegramAudience !== 'citizen') {
        tasks.push(sendTelegram(telegramToken, operatorChatId, formatted.plainText)
          .then(r => ({ ...r, audience: 'operator' as const })));
      }
      if (params.telegramAudience !== 'operator' && /^[1-9]\d*$/.test(extraChatId) && extraChatId !== operatorChatId) {
        tasks.push(sendTelegram(telegramToken, extraChatId, formatted.plainText)
          .then(r => ({ ...r, audience: 'citizen' as const })));
      } else if (params.telegramAudience === 'citizen') {
        tasks.push(Promise.resolve({
          channel: 'telegram', audience: 'citizen', ok: false, http_status: null, latency_ms: 0,
          target_masked: 'withheld', dispatched_at: nowIso, error: 'The separate citizen chat is unavailable.',
        }));
      }
    } else {
      tasks.push(
        Promise.resolve({
          channel: 'telegram',
          ok: false,
          http_status: null,
          latency_ms: 0,
          target_masked: 'unconfigured',
          dispatched_at: nowIso,
          error: 'Telegram needs a bot token and an operator chat ID.',
        })
      );
    }
  }

  if (uniqueChannels.includes('email')) {
    const resendKey = env.RESEND_API_KEY?.trim();
    const emailFrom = env.NOTIFY_EMAIL_FROM?.trim() || 'NyayaFlow <nyayaflow@vyroo.in>';
    const candidateTo = operatorInbox(env);

    if (params.overrideEmailTo?.trim()) {
      tasks.push(
        Promise.resolve({
          channel: 'email',
          ok: false,
          http_status: 403,
          latency_ms: 0,
          target_masked: 'blocked-override',
          dispatched_at: nowIso,
          error: 'Blocked by OutboxFirewall: only the configured inbox is allowed.',
        })
      );
    } else if (!resendKey) {
      tasks.push(
        Promise.resolve({
          channel: 'email',
          ok: false,
          http_status: null,
          latency_ms: 0,
          target_masked: candidateTo ? maskTarget(candidateTo) ?? 'unconfigured' : 'unconfigured',
          dispatched_at: nowIso,
          error: 'Email not configured yet (add RESEND_API_KEY + NOTIFY_EMAIL_TO in .env).',
        })
      );
    } else if (!validInbox(candidateTo)) {
      tasks.push(
        Promise.resolve({
          channel: 'email',
          ok: false,
          http_status: 400,
          latency_ms: 0,
          target_masked: 'invalid-email',
          dispatched_at: nowIso,
          error: 'Set a valid operator inbox in NOTIFY_EMAIL_TO.',
        })
      );
    } else {
      tasks.push(sendResendEmail(resendKey, emailFrom, candidateTo, formatted, !!params.traceId && !trail));
    }
  }

  if (uniqueChannels.includes('whatsapp')) {
    const whatsapp = configuredWhatsApp(env);
    tasks.push(whatsapp ? whatsapp.send(formatted.plainText) : Promise.resolve({
      channel: 'whatsapp', ok: false, http_status: null, latency_ms: 0,
      target_masked: 'unconfigured', dispatched_at: nowIso, error: 'WhatsApp operator number unavailable.',
    }));
  }
  const receipts = await Promise.all(tasks);
  return { receipts, formatted, publicTrailUrl: trail?.url ?? null };
}
