import crypto from 'node:crypto';
import https from 'node:https';
import os from 'node:os';
import type { AuditLog, CaseMessage, Grievance, LanguageCode } from '../../../Other_Files/shared/types.ts';
import { exampleCase } from '../../../Other_Files/shared/caseProgress.ts';
import type { Field } from '../../../Other_Files/shared/workflow.ts';
import {
  extractAudioIntakeWithGemini,
  extractIntakeDeterministicFallback,
  extractIntakeWithGemini,
  type GeminiIntakeExtraction,
} from '../agents/geminiClient.ts';
import { disputeAndReopenGrievance, runGrievancePipeline } from '../agents/pipeline.ts';
import { redisEngine } from '../cache/redisEngine.ts';
import { persistence } from '../db/persistence.ts';
import { pgRepository } from '../db/pgRepository.ts';
import { redactPiiText } from '../controlPlane/redactor.ts';
import { detectPromptInjection } from '../controlPlane/untrusted.ts';
import { detectPromptInjection as detectExtensionInjection } from '../security/injectionDetector.ts';
import { localOnlyCase, protectedCase } from '../workflow/privacy.ts';
import { applyPolicy, blockers, event, stageApproval, workflow } from '../workflow/cases.ts';
import { effective } from '../workflow/policy.ts';
import { canonicalTaluka, talukaAliases } from '../workflow/taluka.ts';
import { confirmRepair } from '../workflow/citizen.ts';
import { requiresPrivacyProtection, routeIntakeExtraction } from '../llm/dualEngineRouter.ts';
import { httpsPostJsonIpv4, liveDeliveryEnabled, sendDirectTelegramMessage } from '../controlPlane/notificationChannels.ts';
import { buildPublicTraceUrl, publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl.ts';
import { publicPortalOrigin } from '../observability/publicTrail.ts';
import { globalStore, NyayaFlowStore } from '../db/store.ts';

export interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramVoice {
  file_id: string;
  duration?: number;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  voice?: TelegramVoice;
  audio?: TelegramVoice;
  photo?: Array<{ file_id: string; width?: number; height?: number }>;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface PendingTelegramDraft {
  draftId: string;
  policy: string;
  chatId: number;
  senderName: string;
  originalText: string;
  extraction: GeminiIntakeExtraction;
  answers?: Record<string, string | number | boolean>;
  awaitingInput?: { kind: 'LOCATION' | 'TEXT' | 'FIELD'; fieldId?: string } | null;
  createdAt: number;
  expiresAt?: number;
}

export interface PendingTelegramFollowup {
  grievanceId: string;
  fieldId: string;
  createdAt: number;
}

export interface PendingTelegramTicketMessage {
  grievanceId: string;
  createdAt: number;
}

export interface TelegramBotTransport {
  sendMessage?: (
    chatId: number,
    text: string,
    replyMarkup?: Record<string, unknown>
  ) => Promise<void>;
  answerCallbackQuery?: (callbackQueryId: string, text?: string) => Promise<void>;
  downloadTelegramFile?: (fileId: string) => Promise<{ base64: string; mimeType: string }>;
}

const DRAFT_TTL_MS = 30 * 60 * 1000;
const FOLLOWUP_TTL_MS = 15 * 60 * 1000;

interface BridgeOptions {
  chatId?: number;
  mirrorToTelegram?: boolean;
  previewScope?: string;
}

interface BridgeReply {
  text: string;
  buttons: Array<{ text: string; callback_data: string }>;
}

export function telegramOperatorChatId(): number | undefined {
  const raw = process.env.TELEGRAM_CHAT_ID?.trim() ?? '';
  return /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined;
}

export interface TelegramBotStatus {
  active: boolean;
  can_mirror?: boolean;
  username: string | null;
  mode: 'polling' | 'webhook' | 'disabled';
  messages_handled: number;
  tickets_created: number;
  last_activity_at: string | null;
  last_error: string | null;
}

export function verifyTelegramWebhookSecret(
  headerSecret: string | undefined,
  envSecret: string | undefined = process.env.TELEGRAM_WEBHOOK_SECRET
): boolean {
  const expected = (envSecret || '').trim();
  const actual = (headerSecret || '').trim();
  if (!expected || !actual) return false;
  const aHash = crypto.createHash('sha256').update(actual).digest();
  const bHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(aHash, bHash);
}

type RepairIntent =
  | { type: 'REVIEW_REPAIR'; grievanceId: string }
  | { type: 'DISPUTE'; grievanceId: string; version: number; reason: string }
  | { type: 'CONFIRM_REPAIR'; grievanceId: string; version: number };

export type ParsedTelegramIntent =
  | { type: 'START' }
  | { type: 'CONFIRM' }
  | { type: 'CANCEL' }
  | { type: 'MY_TICKETS' }
  | { type: 'TRACK'; grievanceId: string }
  | RepairIntent
  | { type: 'ANSWER'; grievanceId: string; rawAnswers: string }
  | { type: 'ASK_OFFICER'; grievanceId: string; message: string }
  | { type: 'COMPLAINT'; text: string };

// Only the canonical positive decimal version printed on the ticket can authorize a decision.
function repairIntent(
  action: 'CONFIRM_REPAIR' | 'DISPUTE',
  id: string,
  rawVersion: string | undefined,
  reason?: string
): RepairIntent {
  const grievanceId = id.toUpperCase();
  const version = rawVersion && /^[1-9]\d*$/.test(rawVersion) ? Number(rawVersion) : NaN;
  if (Number.isSafeInteger(version)) {
    if (action === 'CONFIRM_REPAIR' && !reason) return { type: action, grievanceId, version };
    if (action === 'DISPUTE' && reason) return { type: action, grievanceId, version, reason };
  }
  return { type: 'REVIEW_REPAIR', grievanceId };
}

export function parseTelegramTextIntent(rawText: string): ParsedTelegramIntent {
  const text = rawText.trim();
  if (!text) return { type: 'START' };

  if (/^\/(start|help)\b/i.test(text)) {
    return { type: 'START' };
  }

  if (/^\/(mytickets|my_tickets|tickets|status)\s*$/i.test(text) ||
      /^(my\s+(tickets|complaints|grievances)|माझ्या\s+तक्रारी|मेरी\s+शिकायतें?)$/i.test(text)) {
    return { type: 'MY_TICKETS' };
  }

  if (/^(confirm|yes|submit|ok|होय|हाँ|हां|पुष्टी)$/i.test(text)) {
    return { type: 'CONFIRM' };
  }

  if (/^(cancel|no|abort|रद्द|नको|नहीं)$/i.test(text)) {
    return { type: 'CANCEL' };
  }

  const trackCmd = text.match(/^\/(?:track|status)\s+(GRV-\d{4}-\d+)\b/i);
  if (trackCmd) {
    return { type: 'TRACK', grievanceId: trackCmd[1].toUpperCase() };
  }

  const bareId = text.match(/^(GRV-\d{4}-\d+)$/i);
  if (bareId) {
    return { type: 'TRACK', grievanceId: bareId[1].toUpperCase() };
  }

  const repairCmd = text.match(/^\/(confirm(?:-resolution)?|dispute)\b(.*)$/is);
  if (repairCmd) {
    const ticket = repairCmd[2].match(/^\s+(GRV-\d{4}-\d+)\b(.*)$/is);
    if (!ticket) return { type: 'START' };
    const args = ticket[2].match(/^\s+v(\S+)(?:\s+(.+))?$/s);
    return repairIntent(
      repairCmd[1].toLowerCase() === 'dispute' ? 'DISPUTE' : 'CONFIRM_REPAIR',
      ticket[1],
      args?.[1],
      args?.[2]?.trim()
    );
  }

  const askCmd = text.match(/^\/ask\s+(GRV-\d{4}-\d+)(?:\s+([\s\S]+))?$/i);
  if (askCmd) {
    return {
      type: 'ASK_OFFICER',
      grievanceId: askCmd[1].toUpperCase(),
      message: askCmd[2]?.trim() || '',
    };
  }

  const answerCmd = text.match(/^(?:\/answer|\/followup|\/reply)\s+(GRV-\d{4}-\d+)(?:\s+([\s\S]+))?$/i);
  if (answerCmd) {
    return {
      type: 'ANSWER',
      grievanceId: answerCmd[1].toUpperCase(),
      rawAnswers: answerCmd[2]?.trim() || '',
    };
  }

  return { type: 'COMPLAINT', text: text.slice(0, 1500) };
}

function buildPublicTraceLink(g: Grievance): string {
  const origin = publicPortalOrigin();
  const share = !localOnlyCase(g) && publicLangsmithUrl(g.external_traces?.langsmith?.trace_url);
  return (!origin && share) || buildPublicTraceUrl(g.trace_id, { explicitPublicUrl: origin });
}

function isLocationMissingValue(value: string | null | undefined): boolean {
  const clean = (value || '').trim().toLowerCase();
  return !clean || clean === 'unspecified' || clean === 'unknown' || clean === 'n/a';
}

export function isExtractionLocationMissing(extraction: GeminiIntakeExtraction): boolean {
  return (
    isLocationMissingValue(extraction.taluka) ||
    isLocationMissingValue(extraction.locality) ||
    extraction.missing_fields.includes('taluka_or_locality')
  );
}

function formatLocationDisplay(taluka: string | null | undefined, locality: string | null | undefined): string {
  const missingTaluka = isLocationMissingValue(taluka);
  const missingLocality = isLocationMissingValue(locality);
  if (missingTaluka && missingLocality) return 'Missing (not specified yet)';
  if (missingTaluka) return `${locality} (taluka missing)`;
  if (missingLocality) return `${taluka} (locality missing)`;
  return `${locality}, ${taluka}`;
}

const KNOWN_TALUKAS = new Set(talukaAliases.map(([name]) => name.toLowerCase()));

export function parseLocationUpdateText(raw: string): { taluka: string; locality: string } {
  const cleaned = redactPiiText(raw.trim().replace(/^(?:location|taluka|locality|address|place)\s*[:=-]\s*/i, '').trim()).slice(0, 160);
  const parts = cleaned.split(/\s*[,\/\-|]+\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const first = parts[0];
    const last = parts[parts.length - 1];
    const canonFirst = canonicalTaluka(first);
    const canonLast = canonicalTaluka(last);
    const firstIsTaluka = KNOWN_TALUKAS.has(canonFirst.toLowerCase());
    const lastIsTaluka = KNOWN_TALUKAS.has(canonLast.toLowerCase());
    if (lastIsTaluka && !firstIsTaluka) {
      return { locality: first, taluka: canonLast };
    }
    if (firstIsTaluka && !lastIsTaluka) {
      return { locality: last, taluka: canonFirst };
    }
    return { locality: first, taluka: canonLast };
  }
  const single = cleaned || 'Unspecified';
  return {
    locality: single,
    taluka: canonicalTaluka(single),
  };
}

export function formatWelcomeMessage(): string {
  return [
    '🏛️ NyayaFlow — Nanded District Citizen Assistant',
    '',
    'मराठी / हिंदी / English मध्ये तुमची तक्रार थेट मजकूर किंवा व्हॉइस नोट (Voice Note 🎙️) द्वारे पाठवा.',
    'Send any civic grievance as text or a voice note in Marathi, Hindi, or English.',
    '',
    'Commands:',
    '• Send complaint text or voice note -> AI checks missing details & prepares an editable draft',
    '• /mytickets -> View your filed tickets & recent officer updates',
    '• /track GRV-2026-1001 -> Check live ticket status, officer replies & public trace',
    '• /ask GRV-2026-1001 <message> -> Request a follow-up & officer review on your open ticket',
    '• /answer GRV-2026-1001 <field>=<value> -> Submit requested follow-up details',
    'Use the version shown by /track (for example, v3):',
    '• /confirm GRV-2026-1001 v3 -> Confirm completed repair',
    '• /dispute GRV-2026-1001 v3 <reason> -> Reopen and continue a closed ticket',
    '',
    '🚨 Immediate physical danger? Call emergency helpline 112 right away.',
    'Sensitive, dangerous or uncertain cases go to an officer for review.',
  ].join('\n');
}

export function formatDraftConfirmationMessage(
  extraction: GeminiIntakeExtraction,
  categoryLabel: string,
  opts?: {
    missingPolicyFields?: Field[];
    answers?: Record<string, unknown>;
  }
): string {
  const readback =
    extraction.language === 'mr'
      ? extraction.readback_mr
      : extraction.language === 'hi'
      ? extraction.readback_hi
      : extraction.readback_en;

  const locationMissing = isExtractionLocationMissing(extraction);
  const missingPolicyFields = opts?.missingPolicyFields ?? [];
  const enteredAnswers = opts?.answers ? Object.entries(opts.answers) : [];
  const lines = [
    '📝 Draft Ready — Review, Edit, or Add Missing Details Before Submission',
    '',
    readback,
    '',
    `Category: ${extraction.proposed_category_id || 'Human Review'} (${categoryLabel})`,
    `Location: ${
      locationMissing
        ? 'Missing — please include your taluka/locality in a new message first, or tap Confirm so an officer can ask you.'
        : `${extraction.locality}, ${extraction.taluka}`
    }`,
    `Urgency: ${extraction.urgency} · Confidence: ${Math.round(extraction.confidence * 100)}%`,
  ];

  if (enteredAnswers.length > 0) {
    lines.push(
      `Added details: ${enteredAnswers.map(([k, v]) => `${k}=${String(v)}`).join(', ')}`
    );
  }

  if (extraction.used_deterministic_fallback || extraction.model_used?.includes('deterministic-local-fallback')) {
    lines.push('🛡️ Safety Note: Classified by local fallback mode — this ticket will go directly to Human Officer Review.');
  }

  const missingPrompts: string[] = [];
  if (locationMissing) {
    missingPrompts.push('• Taluka / locality (where the issue occurred)');
  }
  const otherExtractionMissing = extraction.missing_fields.filter(
    (f) => f !== 'taluka_or_locality'
  );
  if (otherExtractionMissing.length > 0) {
    missingPrompts.push(`• Extra details: ${otherExtractionMissing.join(', ')}`);
  }
  for (const field of missingPolicyFields) {
    missingPrompts.push(`• ${field.field_id}: ${field.prompt}`);
  }

  if (extraction.missing_fields.length > 0) {
    lines.push(`Missing details noted: ${extraction.missing_fields.join(', ')}`);
  }
  if (missingPrompts.length > 0) {
    lines.push(
      '',
      '⚠️ Missing details before dispatch (tap a button below or reply right here to add):',
      ...missingPrompts
    );
  }

  lines.push('', 'Tap "✅ Confirm & Submit" below (or reply YES) to file this grievance, or use the edit buttons to update anything first.');
  return lines.join('\n');
}

function ticketStatusLines(g: Grievance): string[] {
  const lines = [`Status: ${g.status} · v${g.case_version}`];
  if ((g.workflow?.confirmation || g.status === 'RESOLVED') && g.workflow?.note && !protectedCase(g)) {
    lines.push(`Completion note: ${redactPiiText(g.workflow.note)}`);
  }
  return lines;
}

function canConfirmRepair(g: Grievance): boolean {
  return g.status === 'IN_PROGRESS' && Boolean(g.workflow?.confirmation) && blockers(g).length === 0;
}

export function formatSubmittedReceiptMessage(g: Grievance): string {
  const traceUrl = buildPublicTraceLink(g);
  const ruleFired = g.escalation_rule_id ?? g.policy_rule_id;
  const lines = [
    `✅ Grievance Registered: ${g.id}`,
    '',
    `Department: ${g.department_name}`,
    `Location: ${protectedCase(g) ? 'Withheld' : formatLocationDisplay(g.taluka, g.locality)}`,
    ...ticketStatusLines(g),
    `Priority: ${g.priority_band} (Score ${g.priority_score})`,
    `Policy Gate: ${g.policy_decision} (${g.policy_rule_id})`,
  ];

  if (g.is_danger_case) {
    lines.push('🚨 Emergency: Call 112 immediately if anyone is in physical danger.');
  }
  if (g.status === 'PENDING_HUMAN_REVIEW') {
    lines.push(`👤 An officer is reviewing this (Rule fired: ${ruleFired}).`);
  }
  if (g.sensitive || g.identity_hiding) {
    lines.push('🛡️ Safeguard: Sensitive / identity-protected case — kept strictly in Human Officer Review (never auto-closed).');
  }
  if (g.ai_auto_closed) {
    lines.push('ℹ️ Simulated Demo Closure: SIMULATED_COMPLETED_DEMO (no real field work order dispatched).');
  }
  if (g.incident_id) {
    lines.push(`🔗 Linked Incident Cluster: ${g.incident_id} (your individual ID ${g.id} is preserved).`);
  }
  const missingFields = g.workflow?.missing ?? [];
  if (missingFields.length > 0 && g.status !== 'RESOLVED') {
    lines.push(
      `📝 Follow-up details requested (${missingFields.join(', ')}). Tap "Answer Follow-up" below or reply: /answer ${g.id} ${missingFields[0]}=<value>`
    );
  }

  lines.push(
    '',
    `Public Audit Trace: ${traceUrl}`,
    `Track anytime: /track ${g.id}`
  );
  return lines.join('\n');
}

export function formatTrackMessage(g: Grievance): string {
  const traceUrl = buildPublicTraceLink(g);
  const ruleFired = g.escalation_rule_id ?? g.policy_rule_id;
  const summary = protectedCase(g)
    ? 'Identity-protected grievance under authorized officer review.'
    : redactPiiText(g.ai_summary).slice(0, 1500);

  const lines = [
    `📋 Ticket Status: ${g.id}`,
    ...ticketStatusLines(g),
    `Department: ${g.department_name}`,
    `Priority: ${g.priority_band} · Policy: ${g.policy_decision} (${g.policy_rule_id})`,
  ];

  if (g.is_danger_case) {
    lines.push('🚨 Emergency: Call 112 immediately if anyone is in physical danger.');
  }
  if (g.status === 'PENDING_HUMAN_REVIEW') {
    lines.push(`👤 An officer is reviewing this (Rule fired: ${ruleFired}).`);
  }
  if (g.ai_auto_closed) {
    lines.push('ℹ️ Simulated Demo Closure: SIMULATED_COMPLETED_DEMO (no real field work order dispatched).');
  }
  const missingFields = g.workflow?.missing ?? [];
  if (missingFields.length > 0 && g.status !== 'RESOLVED') {
    lines.push(`📝 Follow-up details needed: ${missingFields.join(', ')}`);
  }

  const officerReplies = (g.messages ?? []).filter((m) => m.sender_role !== 'CITIZEN');
  if (officerReplies.length > 0 && !protectedCase(g)) {
    const recent = officerReplies.slice(-2);
    lines.push('💬 Latest Officer Updates:');
    for (const msg of recent) {
      lines.push(`• ${msg.sender_label || 'Officer'}: ${redactPiiText(msg.body).slice(0, 220)}`);
    }
  } else if (officerReplies.length > 0 && protectedCase(g)) {
    lines.push(`💬 Officer Updates: ${officerReplies.length} protected update(s) recorded (open Citizen Portal to read securely).`);
  }

  if ((g.followup_count ?? 0) > 0) {
    lines.push(`🔁 Follow-up requests logged on this ticket: ${g.followup_count}`);
  }

  lines.push(
    `Summary: ${summary}`,
    `Public Trace: ${traceUrl}`,
    ''
  );

  const ticket = `${g.id} v${g.case_version}`;
  if (canConfirmRepair(g)) {
    lines.push(
      '🔧 Field work has been reported complete — please confirm if resolved or dispute if still pending:',
      `• Confirm repair: /confirm ${ticket}`,
      `• Dispute: /dispute ${ticket} issue still pending`
    );
  } else if (g.status === 'RESOLVED') {
    lines.push(
      '✅ This ticket has been closed.',
      `Still having an issue? Tap "Reopen & Continue" below or reply: /dispute ${ticket} issue still pending`
    );
  } else if (g.status === 'REOPENED_DISPUTE') {
    lines.push('🔄 This ticket is reopened under dispute and awaiting officer review.');
  } else if (missingFields.length > 0) {
    lines.push(`Reply with details: /answer ${g.id} ${missingFields[0]}=<value> or tap Answer Follow-up below.`);
  } else {
    lines.push(`Need an officer update? Tap "Ask Officer" below or reply: /ask ${g.id} <your question>`);
  }

  return lines.join('\n');
}

function httpsGetBufferIpv4(urlStr: string, timeoutMs = 10000, maxBytes = 5 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        family: 4,
        timeout: timeoutMs,
      },
      (res) => {
        if ((res.statusCode ?? 0) >= 400) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy(new Error('Telegram voice attachment exceeds 5MB safety limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on('timeout', () => req.destroy(new Error(`GET timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    req.end();
  });
}

export function resolveTelegramBotMode(
  env: NodeJS.ProcessEnv = process.env,
  tokenOverride?: string
): 'webhook' | 'polling' | 'disabled' {
  const token = (tokenOverride ?? env.TELEGRAM_BOT_TOKEN ?? '').trim();
  if (token.length <= 15) return 'disabled';
  const explicitMode = (env.NYAYAFLOW_TELEGRAM_MODE || '').trim().toLowerCase();
  const hasWebhookSecret = Boolean((env.TELEGRAM_WEBHOOK_SECRET || '').trim());
  if (explicitMode === 'disabled') return 'disabled';
  if (explicitMode === 'webhook' || hasWebhookSecret) return 'webhook';
  return 'polling';
}

function parseFieldAnswer(
  field: Field | undefined,
  raw: string
): { ok: true; value: string | number | boolean } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!field) {
    return trimmed
      ? { ok: true, value: redactPiiText(trimmed.slice(0, 1000)) }
      : { ok: false, error: 'Please provide a non-empty answer.' };
  }
  if (field.type === 'text') {
    const clean = redactPiiText(trimmed);
    if (!clean || clean.length > 1000) {
      return { ok: false, error: 'Please provide a non-empty text answer (max 1000 characters).' };
    }
    return { ok: true, value: clean };
  }
  if (field.type === 'integer') {
    if (!/^-?\d+$/.test(trimmed)) {
      return { ok: false, error: `Please enter a whole number (${field.constraint}).` };
    }
    const num = Number(trimmed);
    const [min, max] = field.constraint.split('..').map(Number);
    if (!Number.isSafeInteger(num) || num < min || num > max) {
      return { ok: false, error: `Value must be a whole number between ${min} and ${max}.` };
    }
    return { ok: true, value: num };
  }
  if (field.type === 'boolean') {
    const low = trimmed.toLowerCase();
    if (['true', 'yes', 'y', '1', 'होय', 'हाँ', 'हां'].includes(low)) {
      return { ok: true, value: true };
    }
    if (['false', 'no', 'n', '0', 'नाही', 'नहीं', 'नको'].includes(low)) {
      return { ok: true, value: false };
    }
    return { ok: false, error: 'Please answer Yes or No (true/false).' };
  }
  const options = field.constraint.split('|').filter(Boolean);
  const matched = options.find((opt) => opt.toLowerCase() === trimmed.toLowerCase());
  if (!matched) {
    return { ok: false, error: `Please choose one of: ${options.join(', ')}.` };
  }
  return { ok: true, value: matched };
}

function parseFollowupAnswerPairs(
  rawAnswers: string,
  missingFields: string[]
): Record<string, string> {
  const trimmed = rawAnswers.trim();
  if (!trimmed) return {};
  const result: Record<string, string> = {};
  const pairRegex = /([a-zA-Z0-9_]+)\s*[:=]\s*([\s\S]*?)(?=(?:[\n,;]+\s*[a-zA-Z0-9_]+\s*[:=])|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pairRegex.exec(trimmed)) !== null) {
    const key = match[1].trim();
    const val = match[2].trim().replace(/[\s,;]+$/, '');
    if (missingFields.includes(key) && val) {
      result[key] = val;
    }
  }
  if (Object.keys(result).length > 0) {
    return result;
  }
  if (missingFields.length > 0 && !/^[a-zA-Z0-9_]+\s*[:=]/.test(trimmed)) {
    result[missingFields[0]] = trimmed;
  }
  return result;
}

export class NyayaFlowTelegramBot {
  private readonly store: NyayaFlowStore;
  private readonly token: string | null;
  private readonly transport?: TelegramBotTransport;
  private readonly leaseHolderId: string;
  private running = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private offset = 0;
  private rateBuckets = new Map<number, number[]>();
  private finalizingKeys = new Set<string>();
  private pendingFollowups = new Map<number, PendingTelegramFollowup>();
  private pendingTicketMessages = new Map<number, PendingTelegramTicketMessage>();
  private preview?: { draft: string | null; replies: BridgeReply[] };
  private previews = new Map<string, { bot: NyayaFlowTelegramBot; expiresAt: number }>();
  private bridgeChains = new Map<string, Promise<unknown>>();
  private startupRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private status: TelegramBotStatus = {
    active: false,
    username: null,
    mode: 'disabled',
    messages_handled: 0,
    tickets_created: 0,
    last_activity_at: null,
    last_error: null,
  };

  constructor(store: NyayaFlowStore, token?: string, transport?: TelegramBotTransport) {
    this.store = store;
    const raw = (token ?? process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
    this.token = raw.length > 15 ? raw : null;
    this.transport = transport;
    const replica =
      process.env.RAILWAY_REPLICA_ID?.trim() ||
      process.env.K_REVISION?.trim() ||
      process.env.RENDER_INSTANCE_ID?.trim() ||
      os.hostname();
    this.leaseHolderId = `${replica}:${process.pid}`;
  }

  private isAuthorizedPrivateChat(
    chat: { id?: number; type?: string } | undefined,
    from: TelegramUser | undefined
  ): chat is { id: number; type: 'private' } {
    return Boolean(
      chat &&
        typeof chat.id === 'number' &&
        Number.isSafeInteger(chat.id) &&
        chat.id > 0 &&
        chat.type === 'private' &&
        from &&
        typeof from.id === 'number' &&
        Number.isSafeInteger(from.id) &&
        from.id === chat.id
    );
  }

  private isOwnedByTelegramChat(
    grievance: Grievance | undefined,
    chatId: number
  ): grievance is Grievance {
    return Boolean(grievance && grievance.citizen_session_id === this.sessionId(chatId) &&
      exampleCase(grievance) === Boolean(this.preview));
  }

  private sessionId(chatId: number): string {
    return this.preview ? `TELEGRAM-PREVIEW-${chatId}` : `TG-${chatId}`;
  }

  private async extractComplaint(text: string) {
    const categories = Array.from(this.store.categories.values());
    if (this.preview) return extractIntakeDeterministicFallback({ text: redactPiiText(text), categories });
    return routeIntakeExtraction({
      text, categories,
      geminiFallbackFn: () => extractIntakeWithGemini({ text: redactPiiText(text), categories }),
    });
  }

  private getActiveFollowup(chatId: number): PendingTelegramFollowup | null {
    const active = this.pendingFollowups.get(chatId);
    if (!active) return null;
    if (Date.now() - active.createdAt >= FOLLOWUP_TTL_MS) {
      this.pendingFollowups.delete(chatId);
      return null;
    }
    return active;
  }

  private getActiveTicketMessage(chatId: number): PendingTelegramTicketMessage | null {
    const active = this.pendingTicketMessages.get(chatId);
    if (!active) return null;
    if (Date.now() - active.createdAt >= FOLLOWUP_TTL_MS) {
      this.pendingTicketMessages.delete(chatId);
      return null;
    }
    return active;
  }

  private getMissingPolicyFieldsForDraft(
    extraction: GeminiIntakeExtraction,
    answers?: Record<string, unknown>
  ): Field[] {
    if (!this.store.snapshot || !extraction.proposed_category_id) return [];
    const master = this.store.categories.get(extraction.proposed_category_id);
    if (!master) return [];
    const eff = effective(
      this.store.snapshot,
      master,
      extraction.taluka || 'Unspecified',
      answers ?? {}
    );
    return eff.missing.map((id) => this.store.snapshot!.fields[id]).filter(Boolean);
  }

  private formatDraftCategoryLabel(extraction: GeminiIntakeExtraction): string {
    const cat = extraction.proposed_category_id
      ? this.store.categories.get(extraction.proposed_category_id)
      : undefined;
    return cat ? `${cat.category} / ${cat.subcategory}` : 'Manual Officer Classification';
  }

  private buildDraftInlineKeyboard(pending: PendingTelegramDraft): Record<string, unknown> {
    const locationMissing = isExtractionLocationMissing(pending.extraction);
    const missingPolicy = this.getMissingPolicyFieldsForDraft(pending.extraction, pending.answers);
    const rows: { text: string; callback_data: string }[][] = [
      [
        { text: '✅ Confirm & Submit / होय, नोंदवा', callback_data: `confirm:${pending.draftId}` },
        { text: '❌ Cancel / रद्द करा', callback_data: `cancel:${pending.draftId}` },
      ],
      [
        {
          text: locationMissing ? '📍 Add Missing Location' : '📍 Edit Location',
          callback_data: `edit_loc:${pending.draftId}`,
        },
        {
          text: '✏️ Edit Complaint',
          callback_data: `edit_text:${pending.draftId}`,
        },
      ],
    ];

    if (missingPolicy.length > 0) {
      const nextField = missingPolicy[0];
      if (nextField.type === 'boolean') {
        const yesCb = `draft_ans:${pending.draftId}:${nextField.field_id}:true`;
        const noCb = `draft_ans:${pending.draftId}:${nextField.field_id}:false`;
        if (Buffer.byteLength(yesCb, 'utf8') <= 64 && Buffer.byteLength(noCb, 'utf8') <= 64) {
          rows.push([
            { text: `✅ ${nextField.field_id}: Yes`, callback_data: yesCb },
            { text: `❌ ${nextField.field_id}: No`, callback_data: noCb },
          ]);
        } else {
          rows.push([{ text: `📝 Fill ${nextField.field_id}`, callback_data: `fill_missing:${pending.draftId}` }]);
        }
      } else if (nextField.type === 'enum') {
        const opts = nextField.constraint.split('|').filter(Boolean);
        const optRow: { text: string; callback_data: string }[] = [];
        for (const opt of opts) {
          const cb = `draft_ans:${pending.draftId}:${nextField.field_id}:${opt}`;
          if (Buffer.byteLength(cb, 'utf8') <= 64) {
            optRow.push({ text: opt, callback_data: cb });
          }
        }
        if (optRow.length > 0 && optRow.length === opts.length) {
          rows.push(optRow);
        } else {
          rows.push([{ text: `📝 Fill ${nextField.field_id}`, callback_data: `fill_missing:${pending.draftId}` }]);
        }
      } else {
        rows.push([
          {
            text: `📝 Add Missing Detail (${nextField.field_id})`,
            callback_data: `fill_missing:${pending.draftId}`,
          },
        ]);
      }
    }

    return { inline_keyboard: rows };
  }

  private async sendDraftPreview(chatId: number, pending: PendingTelegramDraft, prefix?: string): Promise<void> {
    const missingPolicyFields = this.getMissingPolicyFieldsForDraft(pending.extraction, pending.answers);
    const body = formatDraftConfirmationMessage(
      pending.extraction,
      this.formatDraftCategoryLabel(pending.extraction),
      { missingPolicyFields, answers: pending.answers }
    );
    await this.sendMessage(
      chatId,
      prefix ? `${prefix}\n\n${body}` : body,
      this.buildDraftInlineKeyboard(pending)
    );
  }

  private buildTicketInlineKeyboard(g: Grievance): Record<string, unknown> {
    const rows: { text: string; callback_data: string }[][] = [];
    const missing = g.workflow?.missing ?? [];
    if (g.status !== 'RESOLVED' && missing.length > 0) {
      rows.push([
        {
          text: '📝 Answer Follow-up / माहिती द्या',
          callback_data: `followup:${g.id}`,
        },
      ]);
    }
    if (canConfirmRepair(g)) {
      rows.push([
        {
          text: '✅ Confirm Repair / दुरुस्ती झाली',
          callback_data: `confirm_repair:${g.id}:${g.case_version}`,
        },
        {
          text: '⚠️ असमाधानी / Dispute & Reopen',
          callback_data: `dispute:${g.id}:${g.case_version}`,
        },
      ]);
    } else if (g.status === 'RESOLVED') {
      rows.push([
        {
          text: '🔄 Reopen & Continue / पुन्हा उघडा',
          callback_data: `dispute:${g.id}:${g.case_version}`,
        },
      ]);
    } else if (g.status !== 'REOPENED_DISPUTE') {
      rows.push([
        {
          text: '💬 Ask Officer / Request Follow-up',
          callback_data: `ask_officer:${g.id}`,
        },
      ]);
    }
    rows.push([
      {
        text: '📋 Refresh Status',
        callback_data: `track:${g.id}`,
      },
    ]);
    return { inline_keyboard: rows };
  }

  private async ensureGrievanceLoaded(grievanceId: string, forceFresh = false): Promise<Grievance | undefined> {
    if (this.preview) return this.store.grievances.get(grievanceId);
    const shared = persistence.isSharedDbEnabled;
    if (shared) {
      await this.store.syncFromSharedDbIfStale(1000);
    }
    const local = this.store.grievances.get(grievanceId);
    if (!forceFresh && (local || !shared)) return local;
    if (persistence.mode === 'memory') return local;
    // A repair decision must see changes made within the delta sync cache window.
    const remote = pgRepository.isEnabled
      ? await pgRepository.fetchTicketById(grievanceId)
      : await persistence.fetchRecordById<Grievance>(grievanceId);
    if (remote?.id !== grievanceId) return undefined;
    if (!local || remote.case_version > local.case_version) {
      this.store.upsertGrievance(remote, { fromDeltaSync: true });
    }
    return this.store.grievances.get(grievanceId);
  }

  private async acquirePollerLease(): Promise<boolean> {
    if (redisEngine.isReady) {
      return await redisEngine.tryAcquireRedisLease('telegram_poller', this.leaseHolderId, 45);
    }
    if (pgRepository.isEnabled) {
      return await pgRepository.tryAcquireLease('telegram_poller', this.leaseHolderId, 45);
    }
    return true;
  }

  public getStatus(): TelegramBotStatus {
    return { ...this.status, can_mirror: this.canMirror() };
  }

  private canMirror(): boolean {
    return !this.preview && telegramOperatorChatId() !== undefined &&
      Boolean(this.token || this.transport?.sendMessage) &&
      process.env.NYAYAFLOW_TELEGRAM_MODE?.trim().toLowerCase() !== 'disabled' &&
      !persistence.deliverySuppressed && liveDeliveryEnabled() && this.store.autonomyMode !== 'READ_ONLY';
  }

  private apiUrl(method: string): string {
    return `https://api.telegram.org/bot${encodeURIComponent(this.token!)}/${method}`;
  }

  private isRateLimited(chatId: number): boolean {
    const now = Date.now();
    const recent = (this.rateBuckets.get(chatId) ?? []).filter((ts) => now - ts < 60_000);
    if (recent.length >= 20) {
      this.rateBuckets.set(chatId, recent);
      return true;
    }
    recent.push(now);
    this.rateBuckets.set(chatId, recent);
    return false;
  }

  private async savePendingDraft(draft: PendingTelegramDraft): Promise<void> {
    const withExpiry: PendingTelegramDraft = {
      ...draft,
      expiresAt: draft.expiresAt ?? draft.createdAt + DRAFT_TTL_MS,
    };
    if (this.preview) this.preview.draft = JSON.stringify(withExpiry);
    else await redisEngine.setTelegramDraft(draft.chatId, JSON.stringify(withExpiry), 1800);
  }

  private async loadPendingDraft(chatId: number): Promise<PendingTelegramDraft | null> {
    const raw = this.preview ? this.preview.draft : await redisEngine.getTelegramDraft(chatId);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as PendingTelegramDraft;
      const now = Date.now();
      const expiresAt =
        typeof parsed?.expiresAt === 'number' && Number.isFinite(parsed.expiresAt)
          ? parsed.expiresAt
          : parsed?.createdAt + DRAFT_TTL_MS;
      if (
        !parsed ||
        parsed.chatId !== chatId ||
        typeof parsed.draftId !== 'string' ||
        !parsed.draftId ||
        !Number.isFinite(parsed.createdAt) ||
        parsed.createdAt > now + 60_000 ||
        !Number.isFinite(expiresAt) ||
        now >= expiresAt ||
        typeof parsed.originalText !== 'string' ||
        !parsed.extraction
      ) {
        await this.clearPendingDraft(chatId);
        return null;
      }
      return parsed;
    } catch {
      await this.clearPendingDraft(chatId);
      return null;
    }
  }

  private async clearPendingDraft(chatId: number): Promise<void> {
    if (this.preview) this.preview.draft = null;
    else await redisEngine.deleteTelegramDraft(chatId);
  }

  private async sendMessage(
    chatId: number,
    text: string,
    replyMarkup?: Record<string, unknown>
  ): Promise<void> {
    const trimmed = text.slice(0, 4000);
    if (this.preview) {
      const keyboard = Array.isArray(replyMarkup?.inline_keyboard)
        ? (replyMarkup.inline_keyboard as Array<Array<{ text?: string; callback_data?: string }>>)
        : [];
      const buttons = keyboard
        .flat()
        .filter((b): b is { text: string; callback_data: string } =>
          Boolean(b && typeof b.text === 'string' && typeof b.callback_data === 'string')
        );
      // Sandbox ticket IDs and traces do not refer to real portal records.
      const previewText = trimmed.replace(/^Public (?:Audit )?Trace: .*$/gm, 'Preview only · No public trace.');
      this.preview.replies.push({ text: previewText, buttons });
      return;
    }
    if (persistence.deliverySuppressed) return;
    if (this.transport?.sendMessage) {
      await this.transport.sendMessage(chatId, trimmed, replyMarkup);
      return;
    }
    if (!this.token) return;
    const resp = await httpsPostJsonIpv4(
      this.apiUrl('sendMessage'),
      {
        chat_id: chatId,
        text: trimmed,
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      },
      8000
    );
    if (resp.status >= 400) {
      this.status.last_error = `sendMessage HTTP ${resp.status}`;
      return;
    }
    try {
      const parsed = JSON.parse(resp.body) as { ok?: boolean; description?: string };
      if (parsed.ok === false) {
        this.status.last_error =
          parsed.description?.slice(0, 180) || 'Telegram sendMessage rejected';
      }
    } catch {
      // Non-JSON 2xx response ignored
    }
  }

  private async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    if (this.preview || persistence.deliverySuppressed) return;
    if (this.transport?.answerCallbackQuery) {
      await this.transport.answerCallbackQuery(callbackQueryId, text?.slice(0, 180));
      return;
    }
    if (!this.token) return;
    await httpsPostJsonIpv4(
      this.apiUrl('answerCallbackQuery'),
      {
        callback_query_id: callbackQueryId,
        ...(text ? { text: text.slice(0, 180) } : {}),
      },
      6000
    ).catch(() => undefined);
  }

  private async downloadTelegramFile(fileId: string): Promise<{ base64: string; mimeType: string }> {
    if (this.preview || persistence.deliverySuppressed) throw new Error('Telegram downloads unavailable.');
    if (this.transport?.downloadTelegramFile) {
      return await this.transport.downloadTelegramFile(fileId);
    }
    const metaResp = await httpsPostJsonIpv4(this.apiUrl('getFile'), { file_id: fileId }, 8000);
    const parsed = JSON.parse(metaResp.body) as { ok?: boolean; result?: { file_path?: string } };
    const filePath = parsed.result?.file_path;
    if (!parsed.ok || !filePath || filePath.includes('..')) {
      throw new Error('Could not resolve Telegram voice file path.');
    }
    const downloadUrl = `https://api.telegram.org/file/bot${encodeURIComponent(this.token!)}/${filePath}`;
    const buf = await httpsGetBufferIpv4(downloadUrl, 12000);
    const mimeType = filePath.endsWith('.mp3')
      ? 'audio/mpeg'
      : filePath.endsWith('.wav')
      ? 'audio/wav'
      : filePath.endsWith('.m4a')
      ? 'audio/mp4'
      : 'audio/ogg';
    return { base64: buf.toString('base64'), mimeType };
  }

  private async finalizeDraft(
    chatId: number,
    draftId?: string
  ): Promise<{ status: 'submitted' | 'duplicate' | 'in_flight' | 'stale' | 'missing_or_expired' | 'error'; toast: string }> {
    const pending = await this.loadPendingDraft(chatId);
    if (!pending) {
      await this.sendMessage(
        chatId,
        'No pending grievance draft found (or it expired after 30 minutes). Send your complaint text or voice note first!'
      );
      return { status: 'missing_or_expired', toast: 'Draft expired or no longer active.' };
    }
    if (draftId !== undefined && pending.draftId !== draftId) {
      await this.sendMessage(
        chatId,
        'This draft confirmation is no longer active (it was replaced by a newer draft). Please use the buttons on your latest draft or reply YES.'
      );
      return { status: 'stale', toast: 'This draft was replaced by a newer draft.' };
    }

    const lockKey = `${chatId}:${pending.draftId}`;
    if (this.finalizingKeys.has(lockKey)) {
      return { status: 'in_flight', toast: 'Submission already in progress...' };
    }

    this.finalizingKeys.add(lockKey);
    try {
      const submissionKey = crypto
        .createHash('sha256')
        .update(`telegram:${chatId}:${pending.draftId}`)
        .digest('hex');

      if (!this.preview && persistence.isSharedDbEnabled) {
        await this.store.syncFromSharedDbIfStale(1000);
      }
      const prior = this.store.grievances.get(this.store.submissionIds.get(submissionKey) ?? '');
      if (this.isOwnedByTelegramChat(prior, chatId)) {
        if ((await this.loadPendingDraft(chatId))?.draftId === pending.draftId) {
          await this.clearPendingDraft(chatId);
        }
        await this.sendMessage(
          chatId,
          `ℹ️ This draft was already registered as ${prior.id}.\n\n${formatSubmittedReceiptMessage(prior)}`,
          this.buildTicketInlineKeyboard(prior)
        );
        return { status: 'duplicate', toast: `Already submitted as ${prior.id}.` };
      }

      const idem = this.preview ? null : await redisEngine.acquireIdempotency(submissionKey, 1800);
      if (idem?.status === 'DUPLICATE_PENDING') {
        return { status: 'in_flight', toast: 'Submission already in progress...' };
      }
      if (idem?.status === 'DUPLICATE_COMPLETED') {
        if ((await this.loadPendingDraft(chatId))?.draftId === pending.draftId) {
          await this.clearPendingDraft(chatId);
        }
        const existingId = String(idem.cachedResponse?.grievance_id ?? '');
        const existing = existingId ? await this.ensureGrievanceLoaded(existingId) : undefined;
        if (this.isOwnedByTelegramChat(existing, chatId)) {
          await this.sendMessage(
            chatId,
            `ℹ️ This draft was already registered as ${existing.id}.\n\n${formatSubmittedReceiptMessage(existing)}`,
            this.buildTicketInlineKeyboard(existing)
          );
          return { status: 'duplicate', toast: `Already submitted as ${existing.id}.` };
        }
        await this.sendMessage(
          chatId,
          'ℹ️ This draft was already submitted.'
        );
        return { status: 'duplicate', toast: 'Already submitted.' };
      }

      const ext = pending.extraction;
      const intakeModel = ext.model_used;
      const usedFallback = Boolean(
        ext.used_deterministic_fallback ||
          !intakeModel ||
          intakeModel.includes('deterministic-local-fallback') ||
          pending.policy !== (this.store.snapshot?.digest ?? 'V1')
      );

      let grievance: Grievance;
      try {
        grievance = await runGrievancePipeline(this.store, {
          submission_key: submissionKey,
          answers: pending.answers,
          localProtection: requiresPrivacyProtection(
            pending.originalText,
            this.store.getCategoriesList(),
            ext.proposed_category_id
          ),
          citizen_session_id: this.sessionId(chatId),
          internal_example: Boolean(this.preview),
          citizen_name: pending.senderName,
          citizen_contact: this.preview ? undefined : `telegram:${chatId}`,
          original_text: pending.originalText,
          normalized_english_query: ext.normalized_english_query,
          ai_summary: ext.ai_summary,
          language: ext.language as LanguageCode,
          category_id: ext.proposed_category_id || null,
          taluka: ext.taluka,
          locality: ext.locality,
          landmark: ext.landmark,
          urgency: ext.urgency,
          sentiment: ext.sentiment,
          confidence: ext.confidence,
          intake_model_used: intakeModel,
          used_deterministic_fallback: usedFallback,
        });
      } catch (err) {
        if (!this.preview) await redisEngine.releaseIdempotency(submissionKey);
        this.status.last_error = err instanceof Error ? err.message : 'Pipeline submission error';
        await this.sendMessage(
          chatId,
          'Sorry, we could not register your grievance right now. Your draft is saved — please tap Confirm again in a moment.'
        );
        return { status: 'error', toast: 'Submission failed; please retry.' };
      }

      if (!this.preview) await redisEngine.resolveIdempotency(
        submissionKey,
        { grievance_id: grievance.id },
        86400
      );
      if ((await this.loadPendingDraft(chatId))?.draftId === pending.draftId) {
        await this.clearPendingDraft(chatId);
      }
      if (!this.preview) await redisEngine.publishStateMutation('grievance', grievance.id);
      this.status.tickets_created += 1;
      this.status.last_activity_at = new Date().toISOString();

      await this.sendMessage(
        chatId,
        formatSubmittedReceiptMessage(grievance),
        this.buildTicketInlineKeyboard(grievance)
      );
      return { status: 'submitted', toast: `Submitted as ${grievance.id}.` };
    } finally {
      this.finalizingKeys.delete(lockKey);
    }
  }

  private async showRepairReview(
    chatId: number,
    grievance: Grievance,
    notice: string
  ): Promise<{ ok: boolean; toast: string }> {
    await this.sendMessage(
      chatId,
      `${notice} Please review the current ticket before deciding.\n\n${formatTrackMessage(grievance)}`,
      this.buildTicketInlineKeyboard(grievance)
    );
    return { ok: false, toast: 'Please review the refreshed ticket.' };
  }

  private async handleRepairDecision(
    chatId: number,
    intent: RepairIntent
  ): Promise<{ ok: boolean; toast: string }> {
    const { grievanceId } = intent;
    const grievance = await this.ensureGrievanceLoaded(grievanceId, true);
    if (!this.isOwnedByTelegramChat(grievance, chatId)) {
      await this.sendMessage(chatId, `Ticket ${grievanceId} was not found in active records.`);
      return { ok: false, toast: 'Ticket not found.' };
    }
    if (intent.type === 'REVIEW_REPAIR' || intent.version !== grievance.case_version) {
      const notice = intent.type === 'REVIEW_REPAIR'
        ? 'Use the version shown below and include a reason for /dispute.'
        : 'This ticket has changed.';
      return this.showRepairReview(chatId, grievance, `${notice} No action was taken.`);
    }
    if (intent.type === 'DISPUTE') {
      if (grievance.status === 'REOPENED_DISPUTE') {
        await this.sendMessage(
          chatId,
          `ℹ️ Ticket ${grievance.id} is already reopened under dispute and awaiting human officer review.`,
          this.buildTicketInlineKeyboard(grievance)
        );
        return { ok: true, toast: 'Already reopened under dispute.' };
      }
      if (grievance.status !== 'RESOLVED' && !grievance.workflow?.confirmation) {
        return this.showRepairReview(chatId, grievance, 'There is no reported completion to dispute.');
      }
    } else if (grievance.status === 'RESOLVED') {
      await this.sendMessage(
        chatId,
        `✅ Ticket ${grievance.id} is already confirmed as resolved.\n\n${formatTrackMessage(grievance)}`,
        this.buildTicketInlineKeyboard(grievance)
      );
      return { ok: true, toast: 'Already confirmed as resolved.' };
    } else if (grievance.status === 'REOPENED_DISPUTE') {
      await this.sendMessage(
        chatId,
        `🔄 Ticket ${grievance.id} is currently reopened under dispute and awaiting new field completion.`,
        this.buildTicketInlineKeyboard(grievance)
      );
      return { ok: false, toast: 'Case is reopened under dispute.' };
    } else if (!canConfirmRepair(grievance)) {
      return this.showRepairReview(
        chatId,
        grievance,
        `Ticket ${grievance.id} is not ready for repair confirmation yet (awaiting verified field completion).`
      );
    }

    const key = `repair:${grievanceId}:${intent.version}`;
    if (this.finalizingKeys.has(key)) {
      await this.sendMessage(chatId, `A decision for ${grievanceId} is being saved. Check /track ${grievanceId}.`);
      return { ok: false, toast: 'Decision in progress.' };
    }
    this.finalizingKeys.add(key);
    let updated: Grievance | null = null;
    try {
      if (intent.type === 'DISPUTE') {
        updated = await persistence.runInTransactionAsync(() => {
          // The dispute helper re-reads the store by ID, unlike confirmRepair.
          const current = this.store.grievances.get(grievanceId);
          if (!this.isOwnedByTelegramChat(current, chatId) || current.case_version !== intent.version) return null;
          return disputeAndReopenGrievance(this.store, grievanceId, intent.reason.slice(0, 1000));
        }, { expectedCase: { id: grievanceId, version: intent.version } });
      } else {
        updated = await confirmRepair(this.store, grievance, intent.version, 'telegram');
      }
    } catch (err) {
      this.status.last_error = err instanceof Error ? err.message : 'Repair decision error';
    } finally {
      this.finalizingKeys.delete(key);
    }

    if (!updated) {
      const latest = await this.ensureGrievanceLoaded(grievanceId, true);
      if (!this.isOwnedByTelegramChat(latest, chatId)) {
        await this.sendMessage(chatId, `Ticket ${grievanceId} was not found in active records.`);
        return { ok: false, toast: 'Ticket not found.' };
      }
      return this.showRepairReview(chatId, latest, 'Could not record that decision.');
    }

    if (!this.preview) await redisEngine.publishStateMutation('grievance', updated.id);
    if (intent.type === 'DISPUTE') {
      this.pendingFollowups.delete(chatId);
      await this.sendMessage(
        chatId,
        [
          `🔄 Dispute Recorded & Case Reopened: ${updated.id}`,
          `New Status: ${updated.status}`,
          `Elevated Priority: ${updated.priority_band}`,
          `Department: ${updated.department_name}`,
          'An officer caution alert has been added to Closed-Loop Dispute Memory for human verification.',
          `Public Trace: ${buildPublicTraceLink(updated)}`,
        ].join('\n'),
        this.buildTicketInlineKeyboard(updated)
      );
      return { ok: true, toast: `Reopened ${updated.id}.` };
    }

    this.store.markMutated('grievances');

    await this.sendMessage(
      chatId,
      [
        `✅ Repair Confirmed & Case Resolved: ${updated.id}`,
        ...ticketStatusLines(updated),
        `Department: ${updated.department_name}`,
        `Resolved At: ${updated.workflow?.repairedAt ?? this.store.getEffectiveNowIso()}`,
        `Public Trace: ${buildPublicTraceLink(updated)}`,
        '',
        `If the problem returns, tap Dispute below or reply: /dispute ${updated.id} v${updated.case_version} issue returned`,
      ].join('\n'),
      this.buildTicketInlineKeyboard(updated)
    );
    return { ok: true, toast: `Confirmed ${updated.id} as resolved.` };
  }

  private async promptFollowupField(
    chatId: number,
    grievance: Grievance,
    fieldId: string
  ): Promise<void> {
    const field = this.store.snapshot?.fields[fieldId];
    this.pendingFollowups.set(chatId, {
      grievanceId: grievance.id,
      fieldId,
      createdAt: Date.now(),
    });

    const lines = [
      `📝 Follow-up Question for ${grievance.id} (${fieldId}):`,
      field?.prompt ?? `Please provide ${fieldId}`,
    ];
    const buttons: { text: string; callback_data: string }[][] = [];

    if (field?.type === 'boolean') {
      lines.push('Tap Yes / No below or reply with Yes or No.');
      buttons.push([
        { text: '✅ Yes / होय', callback_data: `ans:${grievance.id}:${fieldId}:true` },
        { text: '❌ No / नाही', callback_data: `ans:${grievance.id}:${fieldId}:false` },
      ]);
    } else if (field?.type === 'enum') {
      const options = field.constraint.split('|').filter(Boolean);
      lines.push(`Allowed choices: ${options.join(', ')}`);
      const row: { text: string; callback_data: string }[] = [];
      for (const opt of options) {
        const cb = `ans:${grievance.id}:${fieldId}:${opt}`;
        if (Buffer.byteLength(cb, 'utf8') <= 64) {
          row.push({ text: opt, callback_data: cb });
        }
      }
      if (row.length > 0 && row.length === options.length) {
        buttons.push(row);
      }
    } else if (field?.type === 'integer') {
      lines.push(`Reply with a whole number (${field.constraint}).`);
    } else {
      lines.push('Reply with your answer text (or send cancel to stop).');
    }

    await this.sendMessage(
      chatId,
      lines.join('\n'),
      buttons.length > 0 ? { inline_keyboard: buttons } : undefined
    );
  }

  private async handleFollowupAnswer(
    chatId: number,
    grievanceId: string,
    rawMap: Record<string, string>
  ): Promise<{ ok: boolean; toast: string }> {
    const grievance = await this.ensureGrievanceLoaded(grievanceId);
    if (!this.isOwnedByTelegramChat(grievance, chatId)) {
      await this.sendMessage(chatId, `Ticket ${grievanceId} was not found in active records.`);
      return { ok: false, toast: 'Ticket not found.' };
    }
    if (grievance.status === 'RESOLVED') {
      this.pendingFollowups.delete(chatId);
      await this.sendMessage(chatId, `Ticket ${grievance.id} is already resolved.`);
      return { ok: false, toast: 'Ticket already resolved.' };
    }
    const missing = grievance.workflow?.missing ?? [];
    if (missing.length === 0) {
      this.pendingFollowups.delete(chatId);
      await this.sendMessage(chatId, `No follow-up details are pending for ${grievance.id}.`);
      return { ok: true, toast: 'No follow-up needed.' };
    }
    if (!this.store.snapshot) {
      await this.sendMessage(
        chatId,
        `Follow-up field definitions for ${grievance.id} are unavailable right now. Please try again later.`
      );
      return { ok: false, toast: 'Field definitions unavailable.' };
    }

    const typedAnswers: Record<string, string | number | boolean> = {};
    const errors: string[] = [];
    for (const fieldId of missing) {
      if (!Object.hasOwn(rawMap, fieldId)) continue;
      const parsed = parseFieldAnswer(this.store.snapshot.fields[fieldId], rawMap[fieldId]);
      if (parsed.ok) {
        typedAnswers[fieldId] = parsed.value;
      } else {
        errors.push(`${fieldId}: ${parsed.error}`);
      }
    }

    if (Object.keys(typedAnswers).length === 0) {
      await this.sendMessage(
        chatId,
        errors.length > 0
          ? `Could not accept your answer for ${grievance.id}:\n${errors.join('\n')}`
          : `Please supply an answer for one of: ${missing.join(', ')} (e.g. /answer ${grievance.id} ${missing[0]}=<value>).`
      );
      return { ok: false, toast: 'Invalid or missing answer.' };
    }

    const updated = structuredClone(grievance);
    const now = this.store.getEffectiveNowIso();
    const prevCount = workflow(updated).missing.length;
    applyPolicy(updated, this.store.snapshot, now, typedAnswers);
    if (workflow(updated).missing.length >= prevCount) {
      await this.sendMessage(
        chatId,
        errors.length > 0
          ? `Could not accept your answer for ${grievance.id}:\n${errors.join('\n')}`
          : `Please provide a valid value for: ${missing.join(', ')}.`
      );
      return { ok: false, toast: 'Invalid answer.' };
    }
    event(updated, now, 'Citizen', 'Follow-up received');
    updated.case_version += 1;

    let publish: (() => void) | undefined;
    try {
      publish = await persistence.runInTransactionAsync(
        () => {
          const approval = stageApproval(this.store, updated, now);
          persistence.persistGrievance(updated);
          return approval;
        },
        { expectedCase: { id: updated.id, version: grievance.case_version } }
      );
    } catch (err) {
      this.status.last_error = err instanceof Error ? err.message : 'Follow-up answer error';
      await this.sendMessage(
        chatId,
        `Could not save follow-up details for ${grievance.id} right now (the ticket was updated). Please check /track ${grievance.id}.`
      );
      return { ok: false, toast: 'Please refresh and retry.' };
    }

    publish?.();
    this.store.upsertGrievance(updated);
    if (!this.preview) await redisEngine.publishStateMutation('grievance', updated.id);
    this.store.markMutated('grievances');

    const remaining = updated.workflow?.missing ?? [];
    if (remaining.length > 0) {
      await this.sendMessage(
        chatId,
        `✅ Saved follow-up answer for ${updated.id}. Remaining details needed: ${remaining.join(', ')}.`
      );
      await this.promptFollowupField(chatId, updated, remaining[0]);
      return { ok: true, toast: 'Saved; next question sent.' };
    }

    this.pendingFollowups.delete(chatId);
    await this.sendMessage(
      chatId,
      [
        `✅ Follow-up answers recorded for ${updated.id}.`,
        ...ticketStatusLines(updated),
        'All requested details are complete and your ticket is updated for officer review/dispatch.',
        `Public Trace: ${buildPublicTraceLink(updated)}`,
      ].join('\n'),
      this.buildTicketInlineKeyboard(updated)
    );
    return { ok: true, toast: 'Follow-up answers saved.' };
  }

  private async handleTicketFollowupMessage(
    chatId: number,
    grievanceId: string,
    rawBody: string,
    senderName: string
  ): Promise<{ ok: boolean; toast: string }> {
    const existing = await this.ensureGrievanceLoaded(grievanceId, true);
    if (!this.isOwnedByTelegramChat(existing, chatId)) {
      await this.sendMessage(chatId, `Ticket ${grievanceId} was not found in active records.`);
      return { ok: false, toast: 'Ticket not found.' };
    }
    if (this.store.autonomyMode === 'READ_ONLY') {
      await this.sendMessage(chatId, 'System is currently in read-only mode. Please try again later.');
      return { ok: false, toast: 'Read-only mode active.' };
    }

    const trimmed = rawBody.trim().slice(0, 2000);
    if (!trimmed) {
      this.pendingTicketMessages.set(chatId, { grievanceId: existing.id, createdAt: Date.now() });
      await this.sendMessage(
        chatId,
        `💬 Send your follow-up question or review request for ${existing.id} right now (or send cancel to stop).`
      );
      return { ok: true, toast: `Send follow-up for ${existing.id}.` };
    }

    const untrustedCheck = detectPromptInjection(trimmed);
    const extCheck = detectExtensionInjection(trimmed);
    const injectionDetected = untrustedCheck.detected || extCheck.detected;
    const sanitizedBody = redactPiiText(trimmed);
    const nowIso = this.store.getEffectiveNowIso();

    const g = structuredClone(existing);
    const expectedVersion = g.case_version;
    if (injectionDetected) {
      g.injection_blocked = true;
      g.injection_flags = Array.from(
        new Set([...(g.injection_flags ?? []), ...untrustedCheck.matched_patterns, ...extCheck.signals])
      );
    }
    g.followup_requested_at = nowIso;
    g.followup_count = (g.followup_count ?? 0) + 1;
    g.case_version += 1;

    const senderLabel = redactPiiText(senderName || g.citizen_name_masked || 'Telegram Citizen');
    let createdLog!: AuditLog;
    let createdMessage!: CaseMessage;
    try {
      await persistence.runInTransactionAsync(
        () => {
          if (injectionDetected) {
            this.store.appendAuditLog({
              grievance_id: g.id,
              actor: 'CONTROL_PLANE',
              agent_name: 'InjectionGuard',
              model: 'deterministic-control-plane',
              confidence: 1.0,
              operation: 'block_prompt_injection',
              policy_decision: 'DENY',
              rule_id: 'INJECTION_BLOCKED',
              policy_version: g.policy_version_applied ?? 1,
              reasoning_summary: `INJECTION_BLOCKED warning on Telegram follow-up for ${g.id}; redacted civic note retained.`,
              trace_id: g.trace_id,
              span_json: {
                patterns: [...untrustedCheck.matched_patterns, ...extCheck.signals],
                sender_role: 'CITIZEN',
              },
              result: 'INJECTION_BLOCKED',
            });
          }
          createdLog = this.store.appendAuditLog({
            grievance_id: g.id,
            actor: g.citizen_session_id,
            agent_name: 'CitizenFollowup',
            model: 'deterministic-control-plane',
            confidence: 1.0,
            operation: 'citizen_followup_message',
            policy_decision: 'ALLOW',
            rule_id: 'RULE_CITIZEN_FOLLOWUP_LOGGED',
            policy_version: g.policy_version_applied ?? 1,
            reasoning_summary: `CITIZEN posted Telegram FOLLOWUP message on ${g.id} (case_version=${g.case_version}).`,
            trace_id: g.trace_id,
            span_json: {
              kind: 'FOLLOWUP',
              sender_role: 'CITIZEN',
              channel: 'telegram',
              case_version: g.case_version,
            },
            result: injectionDetected ? 'INJECTION_BLOCKED' : 'MESSAGE_LOGGED',
          });
          createdMessage = {
            message_id: `MSG-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
            grievance_id: g.id,
            sender_role: 'CITIZEN',
            sender_label: senderLabel,
            kind: 'FOLLOWUP',
            body: sanitizedBody,
            created_at: nowIso,
            audit_log_id: createdLog.log_id,
            rule_id: 'RULE_CITIZEN_FOLLOWUP_LOGGED',
          };
          g.messages = [...(g.messages ?? []), createdMessage];
          persistence.persistGrievance(g);
        },
        { expectedCase: { id: g.id, version: expectedVersion } }
      );
    } catch (err) {
      this.status.last_error = err instanceof Error ? err.message : 'Ticket follow-up error';
      await this.sendMessage(
        chatId,
        `Could not save your follow-up on ${grievanceId} right now. Please try /track ${grievanceId} and retry.`
      );
      return { ok: false, toast: 'Please retry.' };
    }

    this.pendingTicketMessages.delete(chatId);
    this.store.upsertGrievance(g);
    if (!this.preview) await redisEngine.publishStateMutation('grievance', g.id);
    this.store.markMutated('grievance_updated', { grievance_id: g.id });

    await this.sendMessage(
      chatId,
      [
        `💬 Follow-up Sent to Officer on Same Ticket: ${g.id}`,
        ...ticketStatusLines(g),
        `Recorded note: ${protectedCase(g) ? 'Protected under case thread' : sanitizedBody}`,
        'An officer will review this follow-up and post an update directly here and in My Complaints.',
        `Public Trace: ${buildPublicTraceLink(g)}`,
      ].join('\n'),
      this.buildTicketInlineKeyboard(g)
    );
    return { ok: true, toast: `Follow-up sent on ${g.id}.` };
  }

  private async promptDraftMissingField(
    chatId: number,
    pending: PendingTelegramDraft,
    field: Field
  ): Promise<void> {
    pending.awaitingInput = { kind: 'FIELD', fieldId: field.field_id };
    await this.savePendingDraft(pending);

    const lines = [
      `📝 Missing Draft Detail (${field.field_id}):`,
      field.prompt,
    ];
    const buttons: { text: string; callback_data: string }[][] = [];
    if (field.type === 'boolean') {
      const yesCb = `draft_ans:${pending.draftId}:${field.field_id}:true`;
      const noCb = `draft_ans:${pending.draftId}:${field.field_id}:false`;
      if (Buffer.byteLength(yesCb, 'utf8') <= 64 && Buffer.byteLength(noCb, 'utf8') <= 64) {
        buttons.push([
          { text: '✅ Yes / होय', callback_data: yesCb },
          { text: '❌ No / नाही', callback_data: noCb },
        ]);
      }
      lines.push('Tap Yes / No below or reply with Yes or No.');
    } else if (field.type === 'enum') {
      const opts = field.constraint.split('|').filter(Boolean);
      lines.push(`Allowed choices: ${opts.join(', ')}`);
      const row: { text: string; callback_data: string }[] = [];
      for (const opt of opts) {
        const cb = `draft_ans:${pending.draftId}:${field.field_id}:${opt}`;
        if (Buffer.byteLength(cb, 'utf8') <= 64) {
          row.push({ text: opt, callback_data: cb });
        }
      }
      if (row.length > 0 && row.length === opts.length) {
        buttons.push(row);
      }
    } else if (field.type === 'integer') {
      lines.push(`Reply with a whole number (${field.constraint}), or send skip.`);
    } else {
      lines.push('Reply with this detail as text (or send skip).');
    }

    await this.sendMessage(
      chatId,
      lines.join('\n'),
      buttons.length > 0 ? { inline_keyboard: buttons } : undefined
    );
  }

  private async sendMyTicketsList(chatId: number): Promise<void> {
    if (!this.preview && persistence.isSharedDbEnabled) {
      await this.store.syncFromSharedDbIfStale(1000);
    }
    const mine = this.store
      .getGrievancesNewestFirst()
      .filter((g) => this.isOwnedByTelegramChat(g, chatId))
      .slice(0, 6);

    if (mine.length === 0) {
      await this.sendMessage(
        chatId,
        'You have no filed grievances yet in this Telegram chat. Send your complaint text or voice note anytime!'
      );
      return;
    }

    const lines = [`📋 Your Filed Grievances (${mine.length} latest):`, ''];
    const buttons: { text: string; callback_data: string }[][] = [];
    for (const g of mine) {
      const officerMsgs = (g.messages ?? []).filter((m) => m.sender_role !== 'CITIZEN');
      const replyInfo =
        officerMsgs.length > 0
          ? ` · 💬 ${officerMsgs.length} officer update(s)`
          : '';
      const missingInfo =
        (g.workflow?.missing ?? []).length > 0 && g.status !== 'RESOLVED'
          ? ` · 📝 needs ${(g.workflow?.missing ?? []).join(', ')}`
          : '';
      lines.push(
        `• ${g.id} · ${g.status} · ${g.department_name}${replyInfo}${missingInfo}`
      );
      const row: { text: string; callback_data: string }[] = [
        { text: `📋 ${g.id}`, callback_data: `track:${g.id}` },
      ];
      if (g.status !== 'RESOLVED' && g.status !== 'REOPENED_DISPUTE' && !canConfirmRepair(g)) {
        row.push({ text: '💬 Ask Officer', callback_data: `ask_officer:${g.id}` });
      }
      buttons.push(row);
    }
    lines.push('', 'Tap any ticket below to see status & officer replies, or ask a follow-up.');
    await this.sendMessage(chatId, lines.join('\n'), { inline_keyboard: buttons });
  }

  public async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (!this.preview && persistence.deliverySuppressed) return;
    if (update.callback_query) {
      const cq = update.callback_query;
      if (!this.isAuthorizedPrivateChat(cq.message?.chat, cq.from)) return;
      const chatId = cq.message.chat.id;
      const data = cq.data ?? '';
      if (this.isRateLimited(chatId)) {
        await this.answerCallbackQuery(cq.id, 'Too many requests; please wait a moment.');
        return;
      }
      this.status.messages_handled += 1;
      this.status.last_activity_at = new Date().toISOString();

      if (data.startsWith('confirm:')) {
        const res = await this.finalizeDraft(chatId, data.slice('confirm:'.length));
        await this.answerCallbackQuery(cq.id, res.toast);
      } else if (data.startsWith('cancel:')) {
        const reqDraftId = data.slice('cancel:'.length);
        const pending = await this.loadPendingDraft(chatId);
        if (!pending) {
          await this.answerCallbackQuery(cq.id, 'No active draft to cancel.');
          await this.sendMessage(
            chatId,
            'No pending draft found (it may have expired or already been submitted).'
          );
          return;
        }
        if (pending.draftId !== reqDraftId) {
          await this.answerCallbackQuery(cq.id, 'This draft is no longer active.');
          await this.sendMessage(
            chatId,
            'This draft was replaced by a newer draft. Your latest draft is still active.'
          );
          return;
        }
        await this.clearPendingDraft(chatId);
        await this.answerCallbackQuery(cq.id, 'Draft cancelled.');
        await this.sendMessage(chatId, '❌ Draft cancelled. Send a new message anytime to file a complaint.');
      } else if (data.startsWith('edit_loc:')) {
        const reqDraftId = data.slice('edit_loc:'.length);
        const pending = await this.loadPendingDraft(chatId);
        if (!pending || pending.draftId !== reqDraftId) {
          await this.answerCallbackQuery(cq.id, 'Draft expired or replaced.');
          await this.sendMessage(chatId, 'No active matching draft found. Send your complaint text again to create a new draft.');
          return;
        }
        pending.awaitingInput = { kind: 'LOCATION' };
        await this.savePendingDraft(pending);
        await this.answerCallbackQuery(cq.id, 'Send your locality & taluka.');
        await this.sendMessage(
          chatId,
          '📍 Please reply with your locality / area and taluka (for example: "Vazirabad, Nanded" or "Biloli"), or send "skip" to return to the draft.'
        );
      } else if (data.startsWith('edit_text:')) {
        const reqDraftId = data.slice('edit_text:'.length);
        const pending = await this.loadPendingDraft(chatId);
        if (!pending || pending.draftId !== reqDraftId) {
          await this.answerCallbackQuery(cq.id, 'Draft expired or replaced.');
          await this.sendMessage(chatId, 'No active matching draft found. Send your complaint text again to create a new draft.');
          return;
        }
        pending.awaitingInput = { kind: 'TEXT' };
        await this.savePendingDraft(pending);
        await this.answerCallbackQuery(cq.id, 'Send the updated complaint text.');
        await this.sendMessage(
          chatId,
          '✏️ Please reply with your updated complaint description (or send "skip" to keep the current draft).'
        );
      } else if (data.startsWith('fill_missing:')) {
        const reqDraftId = data.slice('fill_missing:'.length);
        const pending = await this.loadPendingDraft(chatId);
        if (!pending || pending.draftId !== reqDraftId) {
          await this.answerCallbackQuery(cq.id, 'Draft expired or replaced.');
          await this.sendMessage(chatId, 'No active matching draft found. Send your complaint text again to create a new draft.');
          return;
        }
        const missingPolicy = this.getMissingPolicyFieldsForDraft(pending.extraction, pending.answers);
        if (missingPolicy.length > 0) {
          await this.answerCallbackQuery(cq.id, `Fill ${missingPolicy[0].field_id}`);
          await this.promptDraftMissingField(chatId, pending, missingPolicy[0]);
        } else if (isExtractionLocationMissing(pending.extraction)) {
          pending.awaitingInput = { kind: 'LOCATION' };
          await this.savePendingDraft(pending);
          await this.answerCallbackQuery(cq.id, 'Send your locality & taluka.');
          await this.sendMessage(
            chatId,
            '📍 Please reply with your locality and taluka (for example: "Cidco, Nanded").'
          );
        } else {
          await this.answerCallbackQuery(cq.id, 'All details complete.');
          await this.sendDraftPreview(chatId, pending, '✅ All required details look complete.');
        }
      } else if (data.startsWith('draft_ans:')) {
        const rest = data.slice('draft_ans:'.length);
        const firstColon = rest.indexOf(':');
        const secondColon = firstColon >= 0 ? rest.indexOf(':', firstColon + 1) : -1;
        if (firstColon <= 0 || secondColon <= firstColon + 1) {
          await this.answerCallbackQuery(cq.id, 'Invalid draft detail selection.');
          return;
        }
        const reqDraftId = rest.slice(0, firstColon);
        const fieldId = rest.slice(firstColon + 1, secondColon);
        const rawVal = rest.slice(secondColon + 1);
        const pending = await this.loadPendingDraft(chatId);
        if (!pending || pending.draftId !== reqDraftId) {
          await this.answerCallbackQuery(cq.id, 'Draft expired or replaced.');
          return;
        }
        const parsed = parseFieldAnswer(this.store.snapshot?.fields[fieldId], rawVal);
        if (!parsed.ok) {
          await this.answerCallbackQuery(cq.id, parsed.error);
          return;
        }
        pending.answers = { ...(pending.answers ?? {}), [fieldId]: parsed.value };
        pending.awaitingInput = null;
        await this.savePendingDraft(pending);
        await this.answerCallbackQuery(cq.id, `Saved ${fieldId}.`);
        await this.sendDraftPreview(chatId, pending, `✅ Added ${fieldId}=${String(parsed.value)} to your draft.`);
      } else if (data.startsWith('ask_officer:')) {
        const gid = data.slice('ask_officer:'.length).toUpperCase();
        const g = await this.ensureGrievanceLoaded(gid);
        if (!this.isOwnedByTelegramChat(g, chatId)) {
          await this.answerCallbackQuery(cq.id, 'Ticket not found.');
          await this.sendMessage(chatId, `Ticket ${gid} was not found.`);
          return;
        }
        this.pendingTicketMessages.set(chatId, { grievanceId: g.id, createdAt: Date.now() });
        await this.answerCallbackQuery(cq.id, `Send message for ${g.id}`);
        await this.sendMessage(
          chatId,
          `💬 Send your follow-up question or review request for ${g.id} below (it will be added directly under ${g.id} for officers to review). Send "cancel" to stop.`
        );
      } else if (data.startsWith('dispute:') || data.startsWith('confirm_repair:')) {
        const [action, id, version, ...extra] = data.split(':');
        if (!/^GRV-\d{4}-\d+$/i.test(id)) {
          await this.answerCallbackQuery(cq.id, 'Invalid ticket. Use /track with your ticket ID.');
          return;
        }
        const intent = repairIntent(
          action === 'dispute' ? 'DISPUTE' : 'CONFIRM_REPAIR',
          id,
          extra.length === 0 ? version : undefined,
          action === 'dispute' ? 'Citizen tapped Dispute & Reopen inside Telegram bot.' : undefined
        );
        const res = await this.handleRepairDecision(chatId, intent);
        await this.answerCallbackQuery(cq.id, res.toast);
      } else if (data.startsWith('followup:')) {
        const gid = data.slice('followup:'.length).toUpperCase();
        const g = await this.ensureGrievanceLoaded(gid);
        if (!this.isOwnedByTelegramChat(g, chatId)) {
          await this.answerCallbackQuery(cq.id, 'Ticket not found.');
          await this.sendMessage(chatId, `Ticket ${gid} was not found.`);
          return;
        }
        const missing = g.workflow?.missing ?? [];
        if (g.status === 'RESOLVED' || missing.length === 0) {
          await this.answerCallbackQuery(cq.id, 'No follow-up needed.');
          await this.sendMessage(chatId, `No follow-up details are pending for ${g.id}.`);
          return;
        }
        await this.answerCallbackQuery(cq.id, `Follow-up for ${g.id}`);
        await this.promptFollowupField(chatId, g, missing[0]);
      } else if (data.startsWith('ans:')) {
        const rest = data.slice('ans:'.length);
        const firstColon = rest.indexOf(':');
        const secondColon = firstColon >= 0 ? rest.indexOf(':', firstColon + 1) : -1;
        if (firstColon <= 0 || secondColon <= firstColon + 1) {
          await this.answerCallbackQuery(cq.id, 'Invalid follow-up selection.');
          return;
        }
        const gid = rest.slice(0, firstColon).toUpperCase();
        const fieldId = rest.slice(firstColon + 1, secondColon);
        const rawVal = rest.slice(secondColon + 1);
        const res = await this.handleFollowupAnswer(chatId, gid, { [fieldId]: rawVal });
        await this.answerCallbackQuery(cq.id, res.toast);
      } else if (data.startsWith('track:')) {
        const gid = data.slice('track:'.length).toUpperCase();
        await this.answerCallbackQuery(cq.id, `Checking ${gid}...`);
        const g = await this.ensureGrievanceLoaded(gid, true);
        if (!this.isOwnedByTelegramChat(g, chatId)) {
          await this.sendMessage(chatId, `Ticket ${gid} was not found.`);
          return;
        }
        await this.sendMessage(chatId, formatTrackMessage(g), this.buildTicketInlineKeyboard(g));
      }
      return;
    }

    const msg = update.message;
    if (!this.isAuthorizedPrivateChat(msg?.chat, msg?.from)) return;
    const chatId = msg.chat.id;
    if (this.isRateLimited(chatId)) {
      await this.sendMessage(chatId, 'Please wait a few seconds before sending more messages.');
      return;
    }

    this.status.messages_handled += 1;
    this.status.last_activity_at = new Date().toISOString();

    const senderName =
      [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim() ||
      msg.from?.username ||
      'Telegram Citizen';

    // Handle Telegram Voice Notes / Audio messages (Marathi, Hindi, English)
    const voiceObj = msg.voice ?? msg.audio;
    if (voiceObj && voiceObj.file_id) {
      await this.sendMessage(chatId, '🎙️ Listening to your voice note via Gemini IntakeAgent...');
      try {
        const { base64, mimeType } = await this.downloadTelegramFile(voiceObj.file_id);
        const categories = Array.from(this.store.categories.values());
        const draftId = crypto.randomUUID();
        const policy = this.store.snapshot?.digest ?? 'V1';
        const extracted = await extractAudioIntakeWithGemini({
          base64Audio: base64,
          mimeType,
          categories,
        });
        const pendingDraft: PendingTelegramDraft = {
          draftId,
          policy,
          chatId,
          senderName,
          originalText: extracted.transcript || extracted.ai_summary,
          extraction: extracted,
          answers: {},
          awaitingInput: null,
          createdAt: Date.now(),
        };
        await this.savePendingDraft(pendingDraft);
        await this.sendDraftPreview(
          chatId,
          pendingDraft,
          `🗣️ Transcript: "${extracted.transcript}"`
        );
      } catch (err) {
        await this.sendMessage(
          chatId,
          'Could not process voice note. Please send your complaint as text in Marathi, Hindi, or English.'
        );
      }
      return;
    }

    const rawText = msg.text ?? msg.caption;
    if (!rawText) {
      if (Array.isArray(msg.photo) && msg.photo.length > 0) {
        await this.sendMessage(
          chatId,
          '📷 Photo received! Please resend it with a short caption describing the issue and location (in Marathi, Hindi, or English).'
        );
      }
      return;
    }
    const intent = parseTelegramTextIntent(rawText);
    const activeFollowup = this.getActiveFollowup(chatId);

    if (activeFollowup) {
      const activeField = this.store.snapshot?.fields[activeFollowup.fieldId];
      const isExplicitStop = /^(cancel|abort|रद्द)$/i.test(rawText.trim());
      if (isExplicitStop) {
        this.pendingFollowups.delete(chatId);
        await this.sendMessage(chatId, '❌ Follow-up prompt cancelled.');
        return;
      }
      if (
        intent.type === 'COMPLAINT' ||
        (activeField?.type === 'boolean' && (intent.type === 'CONFIRM' || intent.type === 'CANCEL'))
      ) {
        await this.handleFollowupAnswer(chatId, activeFollowup.grievanceId, {
          [activeFollowup.fieldId]: rawText.trim(),
        });
        return;
      }
    }

    const activeTicketMsg = this.getActiveTicketMessage(chatId);
    if (activeTicketMsg) {
      const isExplicitStop = /^(cancel|abort|skip|रद्द)$/i.test(rawText.trim());
      if (isExplicitStop) {
        this.pendingTicketMessages.delete(chatId);
        await this.sendMessage(chatId, '❌ Follow-up message cancelled.');
        return;
      }
      if (intent.type === 'COMPLAINT') {
        await this.handleTicketFollowupMessage(chatId, activeTicketMsg.grievanceId, rawText.trim(), senderName);
        return;
      }
    }

    switch (intent.type) {
      case 'START':
        await this.sendMessage(chatId, formatWelcomeMessage());
        return;

      case 'MY_TICKETS':
        await this.sendMyTicketsList(chatId);
        return;

      case 'CONFIRM': {
        const pendingForConfirm = await this.loadPendingDraft(chatId);
        if (pendingForConfirm?.awaitingInput?.kind === 'FIELD' && pendingForConfirm.awaitingInput.fieldId) {
          const fieldId = pendingForConfirm.awaitingInput.fieldId;
          const activeField = this.store.snapshot?.fields[fieldId];
          if (activeField?.type === 'boolean') {
            const parsed = parseFieldAnswer(activeField, rawText.trim());
            if (parsed.ok) {
              pendingForConfirm.answers = { ...(pendingForConfirm.answers ?? {}), [fieldId]: parsed.value };
              pendingForConfirm.awaitingInput = null;
              await this.savePendingDraft(pendingForConfirm);
              await this.sendDraftPreview(
                chatId,
                pendingForConfirm,
                `✅ Added ${fieldId}=${String(parsed.value)} to your draft.`
              );
              return;
            }
          }
        }
        await this.finalizeDraft(chatId);
        return;
      }

      case 'CANCEL': {
        const pending = await this.loadPendingDraft(chatId);
        if (pending?.awaitingInput?.kind === 'FIELD' && pending.awaitingInput.fieldId) {
          const fieldId = pending.awaitingInput.fieldId;
          const activeField = this.store.snapshot?.fields[fieldId];
          if (activeField?.type === 'boolean' && /^(no|नहीं|नाही|नको)$/i.test(rawText.trim())) {
            const parsed = parseFieldAnswer(activeField, rawText.trim());
            if (parsed.ok) {
              pending.answers = { ...(pending.answers ?? {}), [fieldId]: parsed.value };
              pending.awaitingInput = null;
              await this.savePendingDraft(pending);
              await this.sendDraftPreview(
                chatId,
                pending,
                `✅ Added ${fieldId}=${String(parsed.value)} to your draft.`
              );
              return;
            }
          }
        }
        if (pending) {
          await this.clearPendingDraft(chatId);
          await this.sendMessage(chatId, '❌ Pending draft cleared.');
        } else {
          await this.sendMessage(
            chatId,
            'No pending draft found (it may have expired or already been cleared).'
          );
        }
        return;
      }

      case 'TRACK': {
        const g = await this.ensureGrievanceLoaded(intent.grievanceId, true);
        if (!this.isOwnedByTelegramChat(g, chatId)) {
          await this.sendMessage(
            chatId,
            `Ticket ${intent.grievanceId} was not found. Send your complaint text to register a new grievance.`
          );
          return;
        }
        await this.sendMessage(chatId, formatTrackMessage(g), this.buildTicketInlineKeyboard(g));
        return;
      }

      case 'REVIEW_REPAIR':
      case 'CONFIRM_REPAIR':
      case 'DISPUTE':
        await this.handleRepairDecision(chatId, intent);
        return;

      case 'ASK_OFFICER': {
        await this.handleTicketFollowupMessage(chatId, intent.grievanceId, intent.message, senderName);
        return;
      }

      case 'ANSWER': {
        const g = await this.ensureGrievanceLoaded(intent.grievanceId, true);
        if (!this.isOwnedByTelegramChat(g, chatId)) {
          await this.sendMessage(chatId, `Ticket ${intent.grievanceId} was not found.`);
          return;
        }
        const missing = g.workflow?.missing ?? [];
        if (g.status === 'RESOLVED') {
          await this.sendMessage(chatId, `Ticket ${g.id} is already resolved. Use /dispute if the issue persists.`);
          return;
        }
        if (missing.length === 0) {
          await this.handleTicketFollowupMessage(chatId, g.id, intent.rawAnswers, senderName);
          return;
        }
        if (!intent.rawAnswers) {
          await this.promptFollowupField(chatId, g, missing[0]);
          return;
        }
        const rawMap = parseFollowupAnswerPairs(intent.rawAnswers, missing);
        await this.handleFollowupAnswer(chatId, g.id, rawMap);
        return;
      }

      case 'COMPLAINT': {
        const activePending = await this.loadPendingDraft(chatId);
        if (activePending && /^skip$/i.test(intent.text.trim()) && activePending.awaitingInput) {
          activePending.awaitingInput = null;
          await this.savePendingDraft(activePending);
          await this.sendDraftPreview(chatId, activePending, 'Kept your existing draft unchanged.');
          return;
        }
        if (activePending?.awaitingInput) {
          const mode = activePending.awaitingInput;
          if (mode.kind === 'LOCATION') {
            const loc = parseLocationUpdateText(intent.text);
            activePending.extraction = {
              ...activePending.extraction,
              taluka: loc.taluka,
              locality: loc.locality,
              missing_fields: activePending.extraction.missing_fields.filter(
                (f) => f !== 'taluka_or_locality'
              ),
            };
            activePending.originalText = `${activePending.originalText} (${loc.locality}, ${loc.taluka})`.slice(0, 1500);
            activePending.awaitingInput = null;
            await this.savePendingDraft(activePending);
            await this.sendDraftPreview(
              chatId,
              activePending,
              `📍 Updated location on your draft to ${loc.locality}, ${loc.taluka}.`
            );
            return;
          }
          if (mode.kind === 'TEXT') {
            const reExtracted = await this.extractComplaint(intent.text);
            activePending.originalText = intent.text;
            activePending.extraction = {
              ...reExtracted,
              taluka: isLocationMissingValue(reExtracted.taluka) && !isLocationMissingValue(activePending.extraction.taluka)
                ? activePending.extraction.taluka
                : reExtracted.taluka,
              locality: isLocationMissingValue(reExtracted.locality) && !isLocationMissingValue(activePending.extraction.locality)
                ? activePending.extraction.locality
                : reExtracted.locality,
            };
            activePending.awaitingInput = null;
            await this.savePendingDraft(activePending);
            await this.sendDraftPreview(chatId, activePending, '✏️ Updated your draft complaint text.');
            return;
          }
          if (mode.kind === 'FIELD' && mode.fieldId) {
            const field = this.store.snapshot?.fields[mode.fieldId];
            const parsed = parseFieldAnswer(field, intent.text);
            if (!parsed.ok) {
              await this.sendMessage(
                chatId,
                `Could not save ${mode.fieldId}: ${parsed.error}\nPlease try again or send "skip".`
              );
              return;
            }
            activePending.answers = { ...(activePending.answers ?? {}), [mode.fieldId]: parsed.value };
            activePending.awaitingInput = null;
            await this.savePendingDraft(activePending);
            await this.sendDraftPreview(
              chatId,
              activePending,
              `✅ Added ${mode.fieldId}=${String(parsed.value)} to your draft.`
            );
            return;
          }
        }

        // Conversational missing-location completion when citizen replies concisely with location/taluka
        if (
          activePending &&
          isExtractionLocationMissing(activePending.extraction) &&
          intent.text.trim().length <= 45 &&
          !/[?!]/.test(intent.text) &&
          (/^(?:location|taluka|locality|address|place)\s*[:=-]/i.test(intent.text.trim()) ||
            canonicalTaluka(intent.text.trim().split(/[\s,\/]+/).pop() || '') !==
              (intent.text.trim().split(/[\s,\/]+/).pop() || '') ||
            intent.text.trim().split(/\s+/).length <= 3)
        ) {
          const loc = parseLocationUpdateText(intent.text);
          activePending.extraction = {
            ...activePending.extraction,
            taluka: loc.taluka,
            locality: loc.locality,
            missing_fields: activePending.extraction.missing_fields.filter(
              (f) => f !== 'taluka_or_locality'
            ),
          };
          activePending.originalText = `${activePending.originalText} (${loc.locality}, ${loc.taluka})`.slice(0, 1500);
          await this.savePendingDraft(activePending);
          await this.sendDraftPreview(
            chatId,
            activePending,
            `📍 Added missing location (${loc.locality}, ${loc.taluka}) to your active draft.`
          );
          return;
        }

        try {
          const draftId = crypto.randomUUID();
          const policy = this.store.snapshot?.digest ?? 'V1';
          const extracted = await this.extractComplaint(intent.text);
          const pendingDraft: PendingTelegramDraft = {
            draftId,
            policy,
            chatId,
            senderName,
            originalText: intent.text,
            extraction: extracted,
            answers: {},
            awaitingInput: null,
            createdAt: Date.now(),
          };
          await this.savePendingDraft(pendingDraft);
          await this.sendDraftPreview(chatId, pendingDraft);
        } catch (err) {
          this.status.last_error = err instanceof Error ? err.message : 'Intake extraction error';
          await this.sendMessage(
            chatId,
            'Sorry, I had trouble reading that complaint. Please try sending it again briefly in Marathi, Hindi, or English.'
          );
        }
      }
    }
  }

  public async pullUpdatesNow(maxWaitSeconds = 1): Promise<{
    ok: boolean;
    processed_count: number;
    conflict: boolean;
    error?: string;
    status: TelegramBotStatus;
  }> {
    if (this.preview || persistence.deliverySuppressed || this.store.autonomyMode === 'READ_ONLY' ||
        !liveDeliveryEnabled() || (this.token && resolveTelegramBotMode(process.env, this.token) !== 'polling')) {
      return {
        ok: false, processed_count: 0, conflict: false,
        error: 'Manual polling requires live delivery, polling mode and a writable desk.',
        status: this.getStatus(),
      };
    }
    if (!this.token) {
      return {
        ok: false,
        processed_count: 0,
        conflict: false,
        error: 'TELEGRAM_BOT_TOKEN is not configured.',
        status: this.getStatus(),
      };
    }
    try {
      const resp = await httpsPostJsonIpv4(
        this.apiUrl('getUpdates'),
        {
          offset: this.offset,
          timeout: Math.max(0, Math.min(5, maxWaitSeconds)),
          allowed_updates: ['message', 'callback_query'],
        },
        10_000
      );
      if (resp.status === 200) {
        const parsed = JSON.parse(resp.body) as { ok?: boolean; result?: TelegramUpdate[] };
        let processed = 0;
        if (parsed.ok && Array.isArray(parsed.result)) {
          this.status.last_error = null;
          for (const upd of parsed.result) {
            this.offset = Math.max(this.offset, upd.update_id + 1);
            await this.handleUpdate(upd);
            processed += 1;
          }
        }
        return { ok: true, processed_count: processed, conflict: false, status: this.getStatus() };
      }
      if (resp.status === 409) {
        const msg =
          'Polling conflict (HTTP 409): another active server/preview is polling this bot token. Stop the other poller or use Webhook mode.';
        this.status.last_error = msg;
        return {
          ok: false,
          processed_count: 0,
          conflict: true,
          error: msg,
          status: this.getStatus(),
        };
      }
      const errMsg = `getUpdates HTTP ${resp.status}`;
      this.status.last_error = errMsg;
      return {
        ok: false,
        processed_count: 0,
        conflict: false,
        error: errMsg,
        status: this.getStatus(),
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Telegram pull failed';
      this.status.last_error = errMsg;
      return {
        ok: false,
        processed_count: 0,
        conflict: false,
        error: errMsg,
        status: this.getStatus(),
      };
    }
  }

  // Each officer's preview has its own inbox, rate limits and scratch tickets. A
  // real update can arrive for the operator while the preview is still running.
  private previewBot(scope: string): NyayaFlowTelegramBot {
    const now = Date.now();
    for (const [key, entry] of this.previews) {
      if (entry.expiresAt <= now) this.previews.delete(key);
    }
    let bot = this.previews.get(scope)?.bot;
    if (!bot || bot.store.snapshot?.digest !== this.store.snapshot?.digest) {
      const scratch = new NyayaFlowStore();
      if (this.store.snapshot) scratch.installSnapshot(this.store.snapshot);
      scratch.categories = new Map(this.store.categories);
      scratch.departments = new Map(this.store.departments);
      bot = new NyayaFlowTelegramBot(scratch, '');
      bot.preview = { draft: null, replies: [] };
    }
    bot.store.autonomyMode = this.store.autonomyMode;
    this.previews.delete(scope);
    // Each scratch store has a history index. Bound the number retained by a worker.
    if (this.previews.size >= 8) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(scope, { bot, expiresAt: now + DRAFT_TTL_MS });
    return bot;
  }

  private runBridgeExclusive<T>(scope: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.bridgeChains.get(scope) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(fn);
    this.bridgeChains.set(scope, next);
    const cleanup = () => { if (this.bridgeChains.get(scope) === next) this.bridgeChains.delete(scope); };
    next.then(cleanup, cleanup);
    return next;
  }

  public ingestBridgeInput(params: BridgeOptions & { text: string; senderName?: string }) {
    return this.runBridge(params);
  }

  public triggerBridgeCallback(params: BridgeOptions & { callbackData: string }) {
    return this.runBridge(params);
  }

  private runBridge(params: BridgeOptions & ({ text: string; senderName?: string } | { callbackData: string })) {
    const target = telegramOperatorChatId();
    const scope = JSON.stringify([params.previewScope ?? 'local', target]);
    const mirror = params.mirrorToTelegram === true && this.canMirror();
    return this.runBridgeExclusive(scope, async () => {
      if (params.chatId !== undefined && params.chatId !== target) {
        return { chat_id: 0, replies: [] as BridgeReply[], pending_draft_id: null, status: this.getStatus() };
      }
      const { replies, pending } = await persistence.runInSandbox(async () => {
        const bot = this.previewBot(scope);
        const replies: BridgeReply[] = [];
        bot.preview!.replies = replies;
        const now = Date.now();
        // This placeholder only exists inside the isolated bot, never in Redis or a real chat.
        const message = { message_id: now, chat: { id: 1, type: 'private' } };
        const from = { id: message.chat.id, first_name: ('senderName' in params && params.senderName?.trim()) || 'Telegram Citizen' };
        await bot.handleUpdate('text' in params ? {
          update_id: now, message: { ...message, from, text: params.text },
        } : {
          update_id: now, callback_query: { id: `bridge-${now}`, from, message, data: params.callbackData },
        });
        return { replies, pending: await bot.loadPendingDraft(message.chat.id) };
      });
      // Only explicitly requested text can leave the sandbox. Never send a
      // synthetic callback acknowledgement or buttons that act on real tickets.
      if (mirror && target) {
        for (const reply of replies) {
          if (!this.canMirror() || telegramOperatorChatId() !== target) break;
          await this.sendMessage(target, `Preview only · No live ticket changes\n${redactPiiText(reply.text)}`);
        }
      }
      return {
        chat_id: target ?? 0,
        replies,
        pending_draft_id: pending?.draftId ?? null,
        status: this.getStatus(),
      };
    });
  }

  public buildPublicTicketInlineKeyboard(g: Grievance): Record<string, unknown> {
    return this.buildTicketInlineKeyboard(g);
  }

  public async start(): Promise<void> {
    if (this.preview || persistence.deliverySuppressed) return;
    const isTestRunner =
      Boolean(process.env.NODE_TEST_CONTEXT) ||
      process.env.NODE_ENV === 'test' ||
      process.argv.some((a) => a.includes('--test'));

    const mode = resolveTelegramBotMode(process.env, this.token ?? undefined);
    if (mode === 'webhook') {
      this.status.active = true;
      this.status.mode = 'webhook';
      this.status.last_error = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim()
        ? null
        : 'TELEGRAM_WEBHOOK_SECRET is missing; /api/webhooks/telegram will reject requests until configured.';
      return;
    }

    if (mode === 'disabled' || !this.token || isTestRunner || this.running) {
      return;
    }

    try {
      const meResp = await httpsPostJsonIpv4(this.apiUrl('getMe'), {}, 8000);
      const me = JSON.parse(meResp.body) as { ok?: boolean; result?: { username?: string } };
      if (!me.ok) {
        this.status.last_error = `getMe failed (HTTP ${meResp.status})`;
        this.startupRetryTimer = setTimeout(() => void this.start(), 10_000);
        this.startupRetryTimer.unref?.();
        return;
      }
      this.status.username = me.result?.username ?? 'nyayaflowbot';

      this.running = true;
      this.status.active = true;
      this.status.mode = 'polling';
      this.status.last_error = null;
      if (await this.acquirePollerLease()) {
        // Ensure polling mode is clean by removing any stale webhook when we hold the poller lease
        await httpsPostJsonIpv4(
          this.apiUrl('deleteWebhook'),
          { drop_pending_updates: false },
          6000
        ).catch(() => undefined);
      }
      console.log(`Telegram two-way bot active: @${this.status.username} (long-polling IPv4)`);
      this.schedulePoll(100);
    } catch (err) {
      this.status.last_error = err instanceof Error ? err.message : 'Telegram bot startup error';
      console.warn(`Telegram two-way bot could not start: ${this.status.last_error}`);
      this.startupRetryTimer = setTimeout(() => void this.start(), 10_000);
      this.startupRetryTimer.unref?.();
    }
  }

  private schedulePoll(delayMs: number): void {
    if (!this.running) return;
    this.pollTimer = setTimeout(() => {
      void this.pollOnce();
    }, delayMs);
    this.pollTimer.unref?.();
  }

  private async pollOnce(): Promise<void> {
    if (!this.running || !this.token) return;
    try {
      const hasLease = await this.acquirePollerLease();
      if (!hasLease) {
        this.status.last_error = 'Standby: another replica holds the telegram_poller lease.';
        this.schedulePoll(15_000);
        return;
      }
      const resp = await httpsPostJsonIpv4(
        this.apiUrl('getUpdates'),
        {
          offset: this.offset,
          timeout: 15,
          allowed_updates: ['message', 'callback_query'],
        },
        22_000
      );

      if (resp.status === 200) {
        const parsed = JSON.parse(resp.body) as { ok?: boolean; result?: TelegramUpdate[] };
        if (parsed.ok && Array.isArray(parsed.result)) {
          this.status.last_error = null;
          for (const upd of parsed.result) {
            this.offset = Math.max(this.offset, upd.update_id + 1);
            try {
              await this.handleUpdate(upd);
            } catch (err) {
              this.status.last_error =
                err instanceof Error ? err.message : 'Update handling error';
            }
          }
        }
        this.schedulePoll(300);
      } else if (resp.status === 409) {
        // Another instance is polling; report clear guidance and retry gently
        this.status.last_error =
          'Polling conflict (HTTP 409): another active server/preview is polling this bot token. Stop the other poller or use Pull Now.';
        this.schedulePoll(6000);
      } else {
        this.status.last_error = `getUpdates HTTP ${resp.status}`;
        this.schedulePoll(4000);
      }
    } catch (err) {
      this.status.last_error = err instanceof Error ? err.message : 'Polling network error';
      this.schedulePoll(4000);
    }
  }

  public stop(): void {
    this.running = false;
    this.status.active = false;
    this.status.mode = 'disabled';
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.startupRetryTimer) {
      clearTimeout(this.startupRetryTimer);
      this.startupRetryTimer = null;
    }
  }
}

let activeBotInstance: NyayaFlowTelegramBot | null = null;

export function startTelegramBot(store: NyayaFlowStore): NyayaFlowTelegramBot {
  if (!activeBotInstance) {
    activeBotInstance = new NyayaFlowTelegramBot(store);
  }
  void activeBotInstance.start();
  return activeBotInstance;
}

export async function handleTelegramWebhookUpdate(
  store: NyayaFlowStore,
  update: TelegramUpdate
): Promise<{ ok: boolean; deduplicated?: boolean }> {
  const isNew = await redisEngine.markTelegramUpdateSeen(update.update_id);
  if (!isNew) {
    return { ok: true, deduplicated: true };
  }
  if (!activeBotInstance) {
    activeBotInstance = new NyayaFlowTelegramBot(store);
  }
  await activeBotInstance.handleUpdate(update);
  return { ok: true };
}

export async function pullTelegramUpdatesNow(store: NyayaFlowStore) {
  if (!activeBotInstance) {
    activeBotInstance = new NyayaFlowTelegramBot(store);
  }
  return activeBotInstance.pullUpdatesNow(1);
}

export async function ingestTelegramBridgeMessage(
  store: NyayaFlowStore,
  params: BridgeOptions & { text: string; senderName?: string }
) {
  if (!activeBotInstance) {
    activeBotInstance = new NyayaFlowTelegramBot(store);
  }
  return activeBotInstance.ingestBridgeInput(params);
}

export async function triggerTelegramBridgeCallback(
  store: NyayaFlowStore,
  params: BridgeOptions & { callbackData: string }
) {
  if (!activeBotInstance) {
    activeBotInstance = new NyayaFlowTelegramBot(store);
  }
  return activeBotInstance.triggerBridgeCallback(params);
}

export async function notifyTelegramCitizenUpdate(
  store: NyayaFlowStore,
  grievance: Grievance,
  headline?: string
) {
  if (!liveDeliveryEnabled() || persistence.deliverySuppressed || store.autonomyMode === 'READ_ONLY' || localOnlyCase(grievance) || exampleCase(grievance)) return;
  if (!grievance.citizen_session_id?.startsWith('TG-')) return;
  const chatId = grievance.citizen_session_id.slice(3).trim();
  if (!/^[1-9]\d*$/.test(chatId) || !Number.isSafeInteger(Number(chatId))) return;
  const bot = activeBotInstance ?? new NyayaFlowTelegramBot(store);
  const body = headline
    ? `${headline}\n\n${formatTrackMessage(grievance)}`
    : formatTrackMessage(grievance);
  return sendDirectTelegramMessage(chatId, body, bot.buildPublicTicketInlineKeyboard(grievance));
}

export function getTelegramBotStatus(): TelegramBotStatus {
  return (activeBotInstance ?? new NyayaFlowTelegramBot(globalStore)).getStatus();
}
