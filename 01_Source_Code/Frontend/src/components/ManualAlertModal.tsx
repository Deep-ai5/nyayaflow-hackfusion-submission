import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiHttpError } from '../api/client';
import { alertsRestricted, caseProgress } from '../../../Other_Files/shared/caseProgress';
import type { ChannelDeliveryReceipt, Grievance, NotificationChannelsStatus } from '../../../Other_Files/shared/types';
import { SvgDispatchPlane, SvgShieldSeal } from './icons/BespokeIcons';

export type AlertTemplateKey = 'update' | 'escalation' | 'dispatch' | 'confirm_request';

interface ManualAlertModalProps {
  open: boolean;
  onClose: () => void;
  grievance?: Grievance | null;
  initialTemplate?: AlertTemplateKey;
  readOnly?: boolean;
  onSent?: () => Promise<void>;
}

const channels = ['telegram', 'email', 'whatsapp'] as const;
type Channel = typeof channels[number];
const names = { telegram: 'Telegram', email: 'Email', whatsapp: 'WhatsApp' };
const templates: Record<AlertTemplateKey, string> = {
  update: 'Case update',
  escalation: 'SLA escalation',
  dispatch: 'Field inspection',
  confirm_request: 'Citizen confirm',
};
type Result = Awaited<ReturnType<typeof api.sendManualAlert>>;
type TelegramAudience = NonNullable<ChannelDeliveryReceipt['audience']> | 'both';
const receiptKey = (r: ChannelDeliveryReceipt) => `${r.channel}:${r.audience ?? 'operator'}`;

function prefill(template: AlertTemplateKey, g?: Grievance | null) {
  if (template === 'confirm_request') {
    const subject = g
      ? `Confirm repair · ${g.id} · ${g.taluka}`
      : 'Confirm repair · Nanded control room';
    const message = g
      ? `${g.subcategory_name || 'Civic report'} · ${g.taluka}. Work on ${g.id} (${g.department_name}) is marked complete${g.workflow?.proof ? ' with repair proof' : ''}. Please confirm the repair or dispute it in the Citizen Portal${/^TG-[1-9]\d*$/.test(g.citizen_session_id) ? ` or on Telegram (/confirm ${g.id} v${g.case_version})` : ''}.`
      : 'Please confirm whether the reported repair has resolved the issue, or submit a dispute.';
    return { subject, message };
  }
  const subject = `${templates[template]} · ${g ? `${g.id} · ${g.priority_band}` : 'Nanded control room'}`;
  const message = template === 'escalation'
    ? 'Please check the response deadline and confirm who will handle the next action.'
    : template === 'dispatch'
    ? 'Please arrange a site inspection and record the repair, including any required photographs.'
    : g ? caseProgress(g).detail : 'Please review outstanding cases and update the control room on urgent work.';
  return { subject, message: g ? `${g.subcategory_name || 'Civic report'} · ${g.taluka}. ${message}` : message };
}

// A fresh draft for every opening. An SSE refresh of the same case must keep
// typed text, selected channels and the result of an in-flight delivery.
export function ManualAlertModal(props: ManualAlertModalProps) {
  return props.open
    ? <AlertComposer key={`${props.grievance?.id ?? 'broadcast'}:${props.initialTemplate ?? 'update'}`} {...props} />
    : null;
}

function AlertComposer({ grievance: g, initialTemplate = 'update', onClose, onSent, readOnly }: ManualAlertModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const receipt = useRef<HTMLDivElement>(null);
  const [template, setTemplate] = useState<AlertTemplateKey>(initialTemplate);
  const [draft, setDraft] = useState(() => prefill(initialTemplate, g));
  const [reviewedVersion, setReviewedVersion] = useState(g?.case_version);
  const [status, setStatus] = useState<NotificationChannelsStatus>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [selected, select] = useState<Channel[]>([]);
  const [audience, setAudience] = useState<TelegramAudience>('both');
  const [previous, setPrevious] = useState<ChannelDeliveryReceipt[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result>();

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    void api.getAlertChannels().then(({ notifications }) => {
      if (!active) return;
      setStatus(notifications);
      select(channels.filter(key => notifications.channels.some(c => c.channel === key && c.configured) &&
        (!previous.length || previous.some(r => r.channel === key && !r.ok))));
    }).catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [reload, previous]);

  useEffect(() => {
    if (result || error) receipt.current?.focus();
  }, [result, error]);

  const restricted = !!g && alertsRestricted(g);
  const enabled = !restricted && !readOnly && !!status?.manual_alerts_enabled;
  const changed = reviewedVersion !== g?.case_version;
  const configured = (key: Channel) => status?.channels.find(c => c.channel === key && c.configured);
  const recipients = selected.filter(configured);
  const telegramCase = !!g && /^TG-[1-9]\d*$/.test(g.citizen_session_id);
  const hasMissing = status?.channels.some(c => !c.configured && c.missing_env_vars?.length);
  const retryTelegram = previous.filter(r => r.channel === 'telegram' && !r.ok);
  const ready = enabled && !sending && !result && !changed && !!recipients.length && !!draft.subject.trim() && !!draft.message.trim();
  const failed = result?.receipts.filter(r => !r.ok) ?? [];

  const apply = (next: AlertTemplateKey) => {
    setTemplate(next);
    setDraft(prefill(next, g));
    setReviewedVersion(g?.case_version);
    setError('');
  };

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setSending(true);
    setError('');
    try {
      const response = await api.sendManualAlert({
        channels: recipients,
        telegram_audience: recipients.includes('telegram') && audience !== 'both' ? audience : undefined,
        subject: draft.subject.trim(),
        message: draft.message.trim(),
        grievance_id: g?.id,
        case_version: reviewedVersion,
      });
      setStatus(response.notifications);
      const combined = new Map(previous.map(r => [receiptKey(r), r]));
      for (const r of response.receipts) combined.set(receiptKey(r), r);
      setResult({ ...response, receipts: [...combined.values()] });
      // A dashboard refresh failure cannot turn a successful send into a retry.
      void onSent?.().catch(() => {});
    } catch (err) {
      setError(err instanceof ApiHttpError && err.status < 500 ? err.message
        : 'We could not confirm the result. Check the outbox before sending again.');
      if (err instanceof ApiHttpError && err.status === 409) void onSent?.().catch(() => {});
    } finally {
      setSending(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="alert-title" onCancel={e => { e.preventDefault(); if (!sending) onClose(); }}
      className="m-auto w-[calc(100%-1.5rem)] max-w-xl rounded-2xl bg-white text-[#1E1E1C] shadow-2xl backdrop:bg-[#1E1E1C]/50 backdrop:backdrop-blur-[2px]">
      <form onSubmit={send} className="flex max-h-[92dvh] flex-col text-sm">
        <header className="flex items-center justify-between gap-3 bg-[#F4F3F0] px-4 py-3 sm:px-5 border-b border-[#D4DFDA]">
          <div className="min-w-0">
            <h3 id="alert-title" className="font-serif-editorial text-xl">{g ? 'Send case alert' : 'Control room alert'}</h3>
            <p className="text-xs text-[#55544F] [overflow-wrap:anywhere]">
              {g ? `${g.id} · ${g.priority_band} · ${restricted ? 'Internal only' : g.taluka}` : 'General notice · no case attached'}
            </p>
          </div>
          <button type="button" disabled={sending} onClick={onClose} className="tactile-btn-secondary rounded-full px-3 py-2 text-xs">Close</button>
        </header>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 space-y-4">
          {restricted || readOnly ? (
            <p role="alert">{restricted ? 'External alerts are unavailable for this case.' : 'The desk is in read-only mode.'}</p>
          ) : !result && <>
            <fieldset disabled={sending || !enabled} className="min-w-0 space-y-2">
              <legend className="font-semibold text-xs">{previous.length ? 'Retry failed destinations' : 'Send via'}</legend>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {channels.map(key => {
                  const info = configured(key);
                  const available = !!info && (!previous.length || previous.some(r => r.channel === key && !r.ok));
                  const checked = !!info && selected.includes(key);
                  return (
                    <label key={key} className={`flex items-center gap-3 min-w-0 rounded-xl border p-3 ${checked
                      ? 'bg-[#F1EFEA] border-[#1E1E1C]' : 'border-[#D4DFDA]'} ${available && enabled ? 'cursor-pointer' : 'opacity-70'}`}>
                      <input type="checkbox" aria-label={names[key]} checked={checked} disabled={!available}
                        onChange={e => select(e.target.checked ? [...selected, key] : selected.filter(c => c !== key))}
                        className="size-4 shrink-0 accent-[#1E1E1C]" />
                      <span className="min-w-0">
                        <strong className="block font-semibold">{names[key]}</strong>
                        <span className="block text-xs text-[#55544F] [overflow-wrap:anywhere]">
                          {info && key === 'telegram' && audience === 'citizen' ? 'Citizen chat' :
                            info?.target_masked || (status ? 'Not configured' : loadFailed ? 'Unavailable' : 'Checking…')}
                          {info && !available && previous.some(r => r.channel === key && r.ok) ? ' · Accepted' : ''}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {telegramCase && recipients.includes('telegram') && (
                <label className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
                  Telegram recipients
                  <select className="tactile-input rounded-lg p-2 font-normal" value={audience}
                    disabled={retryTelegram.length === 1} onChange={e => setAudience(e.target.value as TelegramAudience)}>
                    <option value="both">Operator and citizen</option>
                    <option value="operator">Operator only</option>
                    <option value="citizen">Citizen only</option>
                  </select>
                </label>
              )}
              <p className="text-xs text-[#55544F] leading-relaxed">
                {telegramCase && recipients.includes('telegram') && audience !== 'operator'
                  ? 'The citizen will receive this message in the Telegram chat that opened the ticket. Email and WhatsApp go to operators.'
                  : 'Only the selected control room destinations will receive this alert.'}
              </p>
            </fieldset>
            {hasMissing && <details className="text-xs text-[#55544F] [overflow-wrap:anywhere]">
              <summary className="cursor-pointer font-medium">Channel setup</summary>
              <p className="mt-2">An administrator can configure these server settings:</p>
              {status?.channels.filter(c => !c.configured).map(c => <p key={c.channel} className="mt-1">
                {names[c.channel]}: <code>{c.missing_env_vars?.join(', ')}</code>
              </p>)}
            </details>}
            {loadFailed ? (
              <p role="alert">Could not check channels. <button type="button" className="underline" onClick={() => setReload(reload + 1)}>Retry</button></p>
            ) : status && !enabled ? (
              <p role="status" className="text-amber-900 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs">
                {status.disabled_reason || 'External delivery is paused on this server.'}{' '}
                <button type="button" className="underline" onClick={() => setReload(reload + 1)}>Check again</button>
              </p>
            ) : null}
            <fieldset disabled={sending} className="space-y-3 min-w-0">
              <legend className="text-xs font-semibold">Message template</legend>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(templates) as AlertTemplateKey[]).map(key => (
                  <button key={key} type="button" aria-pressed={template === key} onClick={() => apply(key)}
                    className={`${template === key ? 'tactile-btn-primary' : 'tactile-btn-secondary'} px-3 py-2 rounded-full text-xs`}>
                    {templates[key]}
                  </button>
                ))}
              </div>
              <label className="block text-xs font-semibold">Subject
                <input required maxLength={160} value={draft.subject} onChange={e => setDraft({ ...draft, subject: e.target.value })}
                  className="tactile-input font-normal mt-1 rounded-xl w-full p-2.5 text-sm" />
              </label>
              <label className="block text-xs font-semibold">Message
                <textarea required rows={3} maxLength={2000} value={draft.message} onChange={e => setDraft({ ...draft, message: e.target.value })}
                  className="tactile-input font-normal mt-1 rounded-xl w-full p-2.5 text-sm" />
              </label>
              {changed && g && (
                <div role="alert" className="bg-amber-50 text-amber-950 rounded-xl p-3 space-y-2 text-xs">
                  <p>Case updated to v{g.case_version}. {caseProgress(g).detail} Review your message before sending.</p>
                  <div className="flex flex-wrap gap-3">
                    <button type="button" className="underline" onClick={() => { setReviewedVersion(g.case_version); setError(''); }}>Keep my draft</button>
                    <button type="button" className="underline" onClick={() => apply(template)}>Use latest details</button>
                  </div>
                </div>
              )}
            </fieldset>
            <p className="flex gap-2 rounded-xl bg-[#F4F3F0] p-3 text-xs leading-relaxed text-[#55544F]">
              <SvgShieldSeal className="size-4 shrink-0 text-[#1E1E1C]" />
              <span>Leave out personal details and links. {g && 'We check the public trail at send time. Email is held if the link fails. Telegram can go out without a link.'}</span>
            </p>
          </>}
          {(result || error) && <div ref={receipt} tabIndex={-1} className="space-y-2 text-sm [overflow-wrap:anywhere] outline-none">
            {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-red-900">{error}</p>}
            {result && (
              <div role="status" className="space-y-3">
                <h4 className="font-semibold">Delivery receipts</h4>
                {result.receipts.map(r => (
                  <div key={receiptKey(r)} className={`rounded-xl border p-3 ${r.ok ? 'bg-[#DDF1E5] text-[#1C7A4C] border-[#BFE3CD]' : 'bg-amber-50 text-amber-950 border-amber-200'}`}>
                    <strong>{names[r.channel]} · {r.ok ? 'Accepted by provider' : 'Not sent'}</strong>
                    <p className="text-xs">{r.audience === 'citizen' ? 'Citizen' : 'Operator'} · {r.target_masked}{r.http_status && ` · HTTP ${r.http_status}`}</p>
                    {r.error && <p className="mt-1">{r.error}</p>}
                  </div>
                ))}
                {!restricted && result.public_trail_url && result.receipts.some(r => r.ok) && (
                  <a className="inline-flex underline text-[#1E1E1C]" href={result.public_trail_url} target="_blank" rel="noopener noreferrer">Open verified public trail ↗</a>
                )}
                {result.outbox_message_id ? <p className="text-xs text-[#55544F] font-mono">Latest outbox entry · {result.outbox_message_id}</p>
                  : <p className="text-xs text-amber-900">Could not save the last receipts. Keep a copy and avoid resending accepted alerts.</p>}
              </div>
            )}
          </div>}
        </div>
        <footer className="flex flex-wrap justify-end gap-2 border-t border-[#D4DFDA] px-4 py-3 sm:px-5">
          <button type="button" disabled={sending} onClick={onClose} className="tactile-btn-secondary px-4 py-2.5 rounded-full">{result ? 'Done' : 'Cancel'}</button>
          {/* Keep these buttons distinct: reusing the clicked DOM node as a submit
              button can send the retry before the officer reviews it. */}
          {result ? enabled && !!failed.length && (
            <button key="review" type="button" onClick={() => {
              const telegram = failed.filter(r => r.channel === 'telegram');
              setAudience(telegram.length === 1 ? telegram[0].audience ?? 'operator' : 'both');
              setPrevious(result.receipts);
              select(channels.filter(c => failed.some(r => r.channel === c)));
              setResult(undefined);
            }} className="tactile-btn-primary px-4 py-2.5 rounded-full">Review failed channels</button>
          ) : (
            <button key="send" type="submit" disabled={!ready} className="tactile-btn-primary px-4 py-2.5 rounded-full disabled:opacity-50 flex items-center gap-2">
              <SvgDispatchPlane className="size-4 shrink-0" />
              {sending ? 'Sending…' : recipients.length === 1 ? `Send ${names[recipients[0]]} alert` : recipients.length ? `Send ${recipients.length} alerts` : 'Select a channel'}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
