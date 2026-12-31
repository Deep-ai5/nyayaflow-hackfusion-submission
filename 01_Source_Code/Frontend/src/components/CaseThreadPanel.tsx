import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Bot,
  CheckCircle2,
  FileText,
  ImagePlus,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  AuditLog,
  CaseMessage,
  CaseMessageKind,
  Grievance,
} from '../../../Other_Files/shared/types';
import {
  formatBytesCompact,
  validateAndCompressImage,
  type CompressedSafeImage,
} from '../utils/imageSecurity';

export interface CaseThreadPanelProps {
  grievance: Grievance;
  mode: 'citizen' | 'officer';
  readOnly?: boolean;
  onGrievanceUpdated?: (g: Grievance) => void;
}

const CITIZEN_QUICK_CHIPS = [
  'Please share current status',
  'Issue has worsened',
  'Crew has not visited yet',
  'Added extra landmark info',
] as const;

const DEFAULT_ESCALATION_NOTE = 'Citizen requested follow-up escalation on open ticket.';

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function getSenderBadge(role: CaseMessage['sender_role']): {
  label: 'Citizen' | 'Officer' | 'System';
  className: string;
} {
  if (role === 'CITIZEN') {
    return {
      label: 'Citizen',
      className: 'bg-[#F1EFEA] text-[#1E1E1C] border-[#B2CFCB]',
    };
  }
  if (role === 'SYSTEM') {
    return {
      label: 'System',
      className: 'bg-[#F4F3F0] text-[#55544F] border-[#D4DFDA]',
    };
  }
  return {
    label: 'Officer',
    className: 'bg-[#1E1E1C] text-white border-[#1E1E1C]',
  };
}

function getKindBadgeClass(kind: CaseMessageKind): string {
  switch (kind) {
    case 'ESCALATION_NUDGE':
      return 'bg-[#FBE7E1] text-[#B23A1E] border-[#F3C4B7]';
    case 'OFFICER_REPLY':
      return 'bg-[#DDF1E5] text-[#1C7A4C] border-[#BFE3CD]';
    case 'STATUS_UPDATE':
      return 'bg-[#F1EFEA] text-[#145F57] border-[#B2CFCB]';
    case 'EVIDENCE_NOTE':
      return 'bg-[#FDF0DA] text-[#7A4F08] border-[#FCD34D]';
    case 'FOLLOWUP':
    default:
      return 'bg-[#F4F3F0] text-[#2C3D3A] border-[#D4DFDA]';
  }
}

export const CaseThreadPanel: React.FC<CaseThreadPanelProps> = ({
  grievance,
  mode,
  readOnly = false,
  onGrievanceUpdated,
}) => {
  const [messages, setMessages] = useState<CaseMessage[]>(() => grievance.messages ?? []);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [showAuditLogs, setShowAuditLogs] = useState(false);

  const [body, setBody] = useState('');
  const [officerKind, setOfficerKind] = useState<'OFFICER_REPLY' | 'STATUS_UPDATE'>('OFFICER_REPLY');
  const [attachment, setAttachment] = useState<CompressedSafeImage | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const isProtected = Boolean(
    grievance.sensitive || grievance.identity_hiding || grievance.is_danger_case
  );

  const fetchThread = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getCaseMessages(grievance.id);
      setMessages(res.messages ?? grievance.messages ?? []);
      setAuditLogs(res.audit_logs ?? []);
    } catch {
      // Fall back gracefully to embedded grievance.messages if the endpoint is unavailable.
      setMessages(grievance.messages ?? []);
    } finally {
      setLoading(false);
    }
  }, [grievance.id, grievance.messages]);

  useEffect(() => {
    setError(null);
    setNotice(null);
    setMessages(grievance.messages ?? []);

    // Skip redundant initial fetch when messages are already populated on the grievance.
    if (grievance.messages !== undefined) {
      return;
    }

    let active = true;
    setLoading(true);
    api
      .getCaseMessages(grievance.id)
      .then((res) => {
        if (!active) return;
        setMessages(res.messages ?? grievance.messages ?? []);
        setAuditLogs(res.audit_logs ?? []);
      })
      .catch(() => {
        if (!active) return;
        setMessages(grievance.messages ?? []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [grievance.id, grievance.case_version, grievance.messages]);

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const compressed = await validateAndCompressImage(file);
      setAttachment(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process image attachment.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const clearAttachment = () => {
    setAttachment(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const sendMessage = async (payload: {
    text: string;
    kind: CaseMessageKind;
    includeAttachment?: boolean;
  }) => {
    const trimmed = payload.text.trim();
    if (!trimmed || submitting || readOnly) return;

    const prevBody = body;
    const prevAttachment = attachment;
    const optimisticId = `optimistic-${crypto.randomUUID()}`;
    const optimisticMsg: CaseMessage = {
      message_id: optimisticId,
      grievance_id: grievance.id,
      sender_role: mode === 'citizen' ? 'CITIZEN' : 'OFFICER',
      sender_label: mode === 'citizen' ? 'Citizen' : 'Officer',
      kind: payload.kind,
      body: trimmed,
      created_at: new Date().toISOString(),
      audit_log_id: 'PENDING',
      rule_id: 'Sending…',
      ...(payload.includeAttachment && attachment
        ? { attachment_preview: attachment.dataUrl }
        : {}),
    };

    setSubmitting(true);
    setError(null);
    setNotice(null);
    setMessages((prev) => [...prev, optimisticMsg]);

    if (payload.text === body) {
      setBody('');
    }
    if (payload.includeAttachment) {
      clearAttachment();
    }

    try {
      const res = await api.postCaseMessage(grievance.id, {
        body: trimmed,
        kind: payload.kind,
        version: grievance.case_version,
        ...(payload.includeAttachment && prevAttachment
          ? {
              proof_base64: prevAttachment.base64,
              proof_mime: prevAttachment.mimeType,
            }
          : {}),
      });

      setMessages((prev) => {
        if (res.grievance?.messages) return res.grievance.messages;
        if (res.message) {
          return prev.map((m) => (m.message_id === optimisticId ? res.message! : m));
        }
        return prev;
      });
      if (res.audit_log) {
        setAuditLogs((prev) =>
          prev.some((l) => l.log_id === res.audit_log.log_id)
            ? prev
            : [...prev, res.audit_log]
        );
      }

      setNotice(
        payload.kind === 'ESCALATION_NUDGE'
          ? 'Delay escalation nudge recorded in control-plane log.'
          : 'Message logged to ticket thread.'
      );
      if (res.grievance) {
        onGrievanceUpdated?.(res.grievance);
      }
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.message_id !== optimisticId));
      if (payload.text === prevBody) {
        setBody((current) => (current ? current : prevBody));
      }
      if (payload.includeAttachment && prevAttachment) {
        setAttachment(prevAttachment);
      }
      setError(err instanceof Error ? err.message : 'Failed to post message.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleChipClick = (chip: string) => {
    setError(null);
    setBody((prev) => {
      const current = prev.trim();
      if (!current || (CITIZEN_QUICK_CHIPS as readonly string[]).includes(current)) {
        return chip;
      }
      return `${current} · ${chip}`;
    });
  };

  const workNote = !isProtected ? grievance.officer_work_note?.trim() || '' : '';
  const copilotEn = !isProtected ? grievance.copilot_draft?.citizen_reply_en?.trim() || '' : '';
  const copilotMr = !isProtected ? grievance.copilot_draft?.citizen_reply_mr?.trim() || '' : '';

  const isTextInMessages = (text: string) =>
    Boolean(text) &&
    messages.some((m) => m.body.trim() === text || m.body.includes(text));

  const showOfficerWorkNote = Boolean(workNote && !isTextInMessages(workNote));
  const showCopilotEn = Boolean(copilotEn && !isTextInMessages(copilotEn));
  const showCopilotMr = Boolean(copilotMr && !isTextInMessages(copilotMr));
  const reminders = grievance.reminders ?? [];

  const handleSendDraftedCopilotReply = () => {
    if (!copilotEn) return;
    const combined = copilotMr ? `${copilotEn}\n\n${copilotMr}` : copilotEn;
    void sendMessage({
      text: combined,
      kind: 'OFFICER_REPLY',
    });
  };

  return (
    <section
      id={`case-thread-${grievance.id}`}
      aria-label={`Ticket Follow-Up & Audit Chat for ${grievance.id}`}
      className="bg-white border border-[#D4DFDA] rounded-xl p-4 space-y-3.5 text-xs text-[#1E1E1C]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#E5ECE8]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#F1EFEA] border border-[#B2CFCB] flex items-center justify-center text-[#1E1E1C] shrink-0">
            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold text-sm text-[#1E1E1C] leading-tight">
                {mode === 'citizen'
                  ? 'Request Officer Follow-Up & Review'
                  : 'Ticket Follow-Up & Officer Review Thread'}
              </h3>
              {(grievance.followup_count ?? 0) > 0 && grievance.status !== 'RESOLVED' && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FDF0DA] text-[#7A4F08] border border-[#FCD34D]">
                  Follow-up requested ({grievance.followup_count})
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#55544F] font-mono">
              {grievance.id} · v{grievance.case_version} · {messages.length}{' '}
              {messages.length === 1 ? 'message' : 'messages'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const next = !showAuditLogs;
              setShowAuditLogs(next);
              if (next && auditLogs.length === 0) {
                void fetchThread();
              }
            }}
            aria-expanded={showAuditLogs}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border transition-colors ${
              showAuditLogs
                ? 'bg-[#1E1E1C] text-white border-[#1E1E1C]'
                : 'bg-[#F1EFEA] text-[#1E1E1C] border-[#B2CFCB] hover:bg-[#D5EAE7]'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {showAuditLogs ? 'Hide' : 'Show'} Control-Plane Audit Logs ({auditLogs.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => void fetchThread()}
            disabled={loading}
            title="Refresh thread"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-medium border border-[#D4DFDA] bg-[#F4F3F0] text-[#2C3D3A] hover:bg-[#E8EFEA] disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Refresh</span>
          </button>
        </div>
      </div>

      {/* Inline Control-Plane Audit Logs */}
      {showAuditLogs && (
        <div
          aria-label="Control-Plane Audit Logs"
          className="rounded-xl border border-[#B2CFCB] bg-[#F4F3F0] p-3 space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#1E1E1C]">
              Immutable Control-Plane Audit Trail
            </span>
            <span className="text-[10px] font-mono text-[#55544F]">
              {auditLogs.length} entries
            </span>
          </div>

          {auditLogs.length === 0 ? (
            <p className="text-[11px] text-[#55544F]">
              No audit records retrieved yet for this ticket.
            </p>
          ) : (
            <ul className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {auditLogs.map((log) => (
                <li
                  key={log.log_id}
                  className="bg-white border border-[#D4DFDA] rounded-lg px-2.5 py-2 space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10px] font-semibold text-[#1E1E1C]">
                        {log.log_id}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#F1EFEA] text-[#1E1E1C] font-mono text-[10px] font-medium">
                        {log.operation}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
                          log.policy_decision === 'ALLOW'
                            ? 'bg-[#DDF1E5] text-[#1C7A4C]'
                            : log.policy_decision === 'DENY'
                            ? 'bg-[#FBE7E1] text-[#B23A1E]'
                            : 'bg-[#FDF0DA] text-[#7A4F08]'
                        }`}
                      >
                        {log.policy_decision}
                      </span>
                      <span className="font-mono text-[10px] text-[#145F57]">
                        {log.rule_id}
                      </span>
                    </div>
                    <time className="text-[10px] font-mono text-[#55544F]">
                      {formatTimestamp(log.timestamp)}
                    </time>
                  </div>
                  {log.reasoning_summary && (
                    <p className="text-[11px] text-[#2C3D3A] leading-snug">
                      {log.reasoning_summary}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Officer Work Note, Drafted Copilot Reply & Reminders */}
      {(showOfficerWorkNote || showCopilotEn || showCopilotMr || reminders.length > 0) && (
        <div className="space-y-2">
          {showOfficerWorkNote && (
            <div className="rounded-xl border border-[#D4DFDA] bg-[#F4F3F0] p-2.5 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#1E1E1C]">
                <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Officer Work Note</span>
              </div>
              <p className="text-xs text-[#1E1E1C] whitespace-pre-wrap [overflow-wrap:anywhere]">
                {workNote}
              </p>
            </div>
          )}

          {(showCopilotEn || showCopilotMr) && (
            <div className="rounded-xl border border-[#B2CFCB] bg-[#F1EFEA]/60 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#1E1E1C]">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Copilot Drafted Citizen Reply</span>
                </div>
                <span className="text-[10px] font-mono text-[#145F57]">Advisory Draft</span>
              </div>
              {showCopilotEn && (
                <p className="text-xs text-[#1E1E1C] whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {copilotEn}
                </p>
              )}
              {showCopilotMr && (
                <p
                  lang="mr"
                  className="text-xs text-[#2C3D3A] whitespace-pre-wrap [overflow-wrap:anywhere] border-t border-[#B2CFCB]/60 pt-1.5"
                >
                  {copilotMr}
                </p>
              )}
            </div>
          )}

          {reminders.length > 0 && (
            <div className="rounded-xl border border-[#D4DFDA] bg-[#FBFCFA] p-2.5 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#145F57]">
                <Bell className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Automated Follow-Up Reminders ({reminders.length})</span>
              </div>
              <ul className="space-y-1">
                {reminders.map((rem) => (
                  <li
                    key={rem.reminder_id}
                    className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] bg-white border border-[#E5ECE8] rounded-lg px-2.5 py-1.5"
                  >
                    <span className="text-[#1E1E1C]">
                      <strong className="font-mono text-[#1E1E1C]">#{rem.reminder_number}</strong>{' '}
                      <span className="font-mono text-[10px] text-[#55544F]">({rem.kind})</span>:{' '}
                      {rem.message}
                    </span>
                    <time className="text-[10px] font-mono text-[#55544F] shrink-0">
                      {formatTimestamp(rem.sent_at)}
                    </time>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Two-way Message Feed */}
      <div className="space-y-2">
        {loading && messages.length === 0 ? (
          <div className="rounded-xl border border-[#E5ECE8] bg-[#F4F3F0] p-4 text-center text-[#55544F]">
            Loading ticket thread…
          </div>
        ) : messages.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#D4DFDA] bg-[#FBFCFA] p-4 text-center text-[#55544F]">
            No follow-up messages yet on this ticket. Use the composer below to post an update.
          </div>
        ) : (
          <ul className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {messages.map((msg) => {
              const senderBadge = getSenderBadge(msg.sender_role);
              return (
                <li
                  key={msg.message_id}
                  className="rounded-xl border border-[#D4DFDA] bg-[#FBFCFA] p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${senderBadge.className}`}
                      >
                        {senderBadge.label === 'Citizen' ? (
                          <User className="w-2.5 h-2.5" aria-hidden="true" />
                        ) : senderBadge.label === 'System' ? (
                          <Bot className="w-2.5 h-2.5" aria-hidden="true" />
                        ) : (
                          <ShieldCheck className="w-2.5 h-2.5" aria-hidden="true" />
                        )}
                        {senderBadge.label}
                      </span>

                      {msg.sender_label && (
                        <span className="text-[11px] font-medium text-[#2C3D3A]">
                          {msg.sender_label}
                        </span>
                      )}

                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-medium border ${getKindBadgeClass(
                          msg.kind
                        )}`}
                      >
                        {msg.kind}
                      </span>

                      {msg.delivered_via_telegram && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#F1EFEA] text-[#1E1E1C] border border-[#B2CFCB]">
                          <CheckCircle2 className="w-2.5 h-2.5" aria-hidden="true" />
                          Accepted by Telegram
                        </span>
                      )}
                    </div>

                    <time className="text-[10px] font-mono text-[#55544F]">
                      {formatTimestamp(msg.created_at)}
                    </time>
                  </div>

                  <p className="text-xs text-[#1E1E1C] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {msg.body}
                  </p>

                  {msg.attachment_preview && (
                    <figure className="pt-1">
                      <img
                        src={msg.attachment_preview}
                        alt="Ticket follow-up attachment"
                        loading="lazy"
                        className="max-w-xs max-h-48 rounded-lg border border-[#D4DFDA] object-cover"
                      />
                    </figure>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {msg.message_id.startsWith('optimistic-') ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F4F3F0] border border-[#D4DFDA] font-mono text-[10px] text-[#55544F] italic">
                        Sending…
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-[#D4DFDA] font-mono text-[10px] text-[#145F57]">
                        <ShieldCheck className="w-2.5 h-2.5 text-[#1E1E1C]" aria-hidden="true" />
                        <span>{msg.audit_log_id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{msg.rule_id}</span>
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Status / Error Feedback */}
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-[#F3C4B7] bg-[#FBE7E1] px-3 py-2 text-[11px] text-[#B23A1E]"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[#BFE3CD] bg-[#DDF1E5] px-3 py-2 text-[11px] text-[#1C7A4C]"
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {/* Composer */}
      {!readOnly && mode === 'citizen' && (
        <div className="pt-2 border-t border-[#E5ECE8] space-y-2.5">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick follow-up prompts">
            {CITIZEN_QUICK_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={submitting}
                onClick={() => handleChipClick(chip)}
                className="px-2.5 py-1 rounded-full text-[11px] font-medium border border-[#B2CFCB] bg-[#F1EFEA]/70 text-[#1E1E1C] hover:bg-[#F1EFEA] transition-colors disabled:opacity-50"
              >
                {chip}
              </button>
            ))}
          </div>

          <textarea
            rows={2}
            maxLength={2000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={submitting}
            placeholder="Write a follow-up update, landmark detail, or current site condition…"
            aria-label="Citizen follow-up message"
            className="w-full rounded-xl border border-[#D4DFDA] bg-[#FBFCFA] px-3 py-2 text-xs text-[#1E1E1C] placeholder:text-[#647874] focus:outline-none focus:border-[#1E1E1C] focus:ring-1 focus:ring-[#1E1E1C]"
          />

          {attachment && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#B2CFCB] bg-[#F1EFEA]/50 px-2.5 py-1.5">
              <div className="flex items-center gap-2 min-w-0">
                <img
                  src={attachment.dataUrl}
                  alt="Selected attachment preview"
                  className="w-10 h-10 rounded-lg object-cover border border-[#D4DFDA] shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-[#1E1E1C] truncate">
                    {attachment.originalName}
                  </p>
                  <p className="text-[10px] font-mono text-[#55544F]">
                    {formatBytesCompact(attachment.compressedBytes)} · EXIF stripped
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={clearAttachment}
                aria-label="Remove attachment"
                className="p-1 rounded-full text-[#55544F] hover:text-[#1E1E1C] hover:bg-white"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {!isProtected && (
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[#D4DFDA] bg-[#F4F3F0] text-[#145F57] hover:bg-[#E8EFEA] cursor-pointer text-[11px] font-medium">
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{attachment ? 'Change Photo' : 'Attach Photo'}</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => void handlePhotoChange(e)}
                    disabled={submitting}
                    className="sr-only"
                  />
                </label>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  void sendMessage({
                    text: body.trim() || DEFAULT_ESCALATION_NOTE,
                    kind: 'ESCALATION_NUDGE',
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[#F3C4B7] bg-[#FBE7E1] text-[#B23A1E] hover:bg-[#FADADA] text-[11px] font-semibold disabled:opacity-50"
              >
                <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Nudge / Escalate Delay</span>
              </button>

              <button
                type="button"
                disabled={submitting || !body.trim()}
                onClick={() =>
                  void sendMessage({
                    text: body,
                    kind: 'FOLLOWUP',
                    includeAttachment: true,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1E1E1C] hover:bg-[#145F57] text-white text-[11px] font-semibold disabled:opacity-50 transition-colors"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{submitting ? 'Sending…' : 'Send Follow-Up'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {!readOnly && mode === 'officer' && (
        <div className="pt-2 border-t border-[#E5ECE8] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-full border border-[#D4DFDA] bg-[#F4F3F0] p-0.5">
              {(['OFFICER_REPLY', 'STATUS_UPDATE'] as const).map((kindOption) => (
                <button
                  key={kindOption}
                  type="button"
                  onClick={() => setOfficerKind(kindOption)}
                  aria-pressed={officerKind === kindOption}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                    officerKind === kindOption
                      ? 'bg-[#1E1E1C] text-white'
                      : 'text-[#2C3D3A] hover:text-[#1E1E1C]'
                  }`}
                >
                  {kindOption === 'OFFICER_REPLY' ? 'Official Reply' : 'Status Update'}
                </button>
              ))}
            </div>

            {copilotEn && (
              <button
                type="button"
                disabled={submitting}
                onClick={handleSendDraftedCopilotReply}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[#B2CFCB] bg-[#F1EFEA] hover:bg-[#D5EAE7] text-[#1E1E1C] text-[11px] font-semibold disabled:opacity-50 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Send Drafted Copilot Reply</span>
              </button>
            )}
          </div>

          <textarea
            rows={2}
            maxLength={2000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={submitting}
            placeholder="Write an official officer reply or field status update…"
            aria-label="Officer reply message"
            className="w-full rounded-xl border border-[#D4DFDA] bg-[#FBFCFA] px-3 py-2 text-xs text-[#1E1E1C] placeholder:text-[#647874] focus:outline-none focus:border-[#1E1E1C] focus:ring-1 focus:ring-[#1E1E1C]"
          />

          <div className="flex justify-end">
            <button
              type="button"
              disabled={submitting || !body.trim()}
              onClick={() =>
                void sendMessage({
                  text: body,
                  kind: officerKind,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1E1E1C] hover:bg-[#145F57] text-white text-[11px] font-semibold disabled:opacity-50 transition-colors"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{submitting ? 'Sending…' : 'Send Official Reply'}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
