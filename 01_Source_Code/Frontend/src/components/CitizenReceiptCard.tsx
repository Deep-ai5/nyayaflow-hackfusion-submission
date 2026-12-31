import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { Grievance } from '../../../Other_Files/shared/types';
import { tracePath } from '../../../Other_Files/shared/publicUrl';
import { usePublicTraceLinks } from './usePublicTraceLinks';
import { SvgCheckBadge, SvgShieldSeal } from './icons/BespokeIcons';

interface CitizenReceiptCardProps {
  grievance: Grievance;
  viewTraceLabel?: string;
  onDismiss?: () => void;
  compact?: boolean;
}

export const CitizenReceiptCard: React.FC<CitizenReceiptCardProps> = ({
  grievance,
  viewTraceLabel = 'View trace',
  onDismiss,
  compact = false,
}) => {
  const [qr, setQr] = useState<{ target: string; image: string }>();
  const [copied, setCopied] = useState<string>();
  const [manualCopy, setManualCopy] = useState<string>();
  const [copiedTrack, setCopiedTrack] = useState(false);

  const blocked = !!(grievance.sensitive || grievance.identity_hiding || grievance.is_danger_case || grievance.injection_blocked);
  const links = usePublicTraceLinks(grievance.trace_id, blocked);
  const fullTraceUrl = links?.url;
  const telegramTrackUrl = `https://t.me/nyayaflowbot?start=track_${encodeURIComponent(grievance.id)}`;
  const telegramTrackCommand = `/track ${grievance.id}`;
  const latestPolicyChange = grievance.policy_history?.at(-1);
  const langsmithUrl = links?.langsmith;
  const langfuseUrl = links?.langfuse;
  const shareUrl = fullTraceUrl || langsmithUrl || langfuseUrl;
  const qrDataUrl = qr && qr.target === fullTraceUrl ? qr.image : null;

  useEffect(() => {
    let active = true;
    if (!fullTraceUrl) return;
    QRCode.toDataURL(fullTraceUrl, {
      width: 140,
      margin: 4,
      color: { dark: '#1E1E1C', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQr({ target: fullTraceUrl, image: url });
      })
      .catch(() => {
        if (active) setQr(undefined);
      });
    return () => {
      active = false;
    };
  }, [fullTraceUrl]);

  const handleCopyUrl = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(shareUrl);
      window.setTimeout(() => setCopied(undefined), 1800);
    } catch {
      setManualCopy(shareUrl);
    }
  };

  const handleCopyTrackCommand = async () => {
    try {
      await navigator.clipboard.writeText(telegramTrackCommand);
      setCopiedTrack(true);
      window.setTimeout(() => setCopiedTrack(false), 1800);
    } catch {
      setCopiedTrack(false);
    }
  };

  return (
    <div
      aria-label={`Digital grievance receipt for ${grievance.id}`}
      className={`tactile-card rounded-2xl border-[#DCD9D2] bg-white space-y-2.5 ${
        compact ? 'p-3' : 'p-4'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1C7A4C]">
            <SvgCheckBadge className="w-3.5 h-3.5 shrink-0" />
            <span>Official Complaint Receipt · डिजिटल तक्रार पावती</span>
          </div>
          {!blocked && <p className="text-[11px] text-[#55544F] mt-0.5" role="status">
            {qrDataUrl ? 'Scan the QR code to see the public status and AI decisions.'
              : links === undefined ? 'Checking public access…'
              : !fullTraceUrl ? 'Public audit page unavailable. You can still view the trace here.' : null}
          </p>}
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="text-[11px] font-medium text-[#55544F] hover:text-[#1E1E1C] shrink-0"
          >
            Dismiss
          </button>
        )}
      </div>

      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 pt-1">
        {fullTraceUrl && qrDataUrl && (
          <img
            src={qrDataUrl}
            alt={`Scannable QR code for grievance ${grievance.id} public trace`}
            className="w-24 h-24 rounded-xl border border-[#D4DFDA] bg-white p-1 shrink-0"
          />
        )}

        <div className="flex-1 min-w-0 space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-mono font-semibold text-[#1E1E1C]">
              {grievance.id}
            </span>
            <span aria-hidden="true" className="text-[#647874]">
              ·
            </span>
            <span className="font-mono font-semibold text-[#1E1E1C]">
              {grievance.priority_band}
            </span>
            <span aria-hidden="true" className="text-[#647874]">
              ·
            </span>
            <span className="font-mono text-[#1E1E1C]">{grievance.status}</span>
          </div>

          <div className="text-[#2C3D3A]">
            {grievance.department_name} · {grievance.taluka} /{' '}
            {grievance.locality}
          </div>

          {grievance.status === 'PENDING_HUMAN_REVIEW' && (
            <div className="px-2.5 py-1.5 rounded-lg bg-[#F1EFEA] border border-[#B2CFCB] text-[11px] font-medium text-[#1E1E1C]">
              An officer is reviewing this before any action or closure.
            </div>
          )}

          {(grievance.is_danger_case || (grievance.sensitive && grievance.priority_band === 'P1')) && (
            <div
              role="alert"
              className="px-2.5 py-1.5 rounded-lg bg-[#FBE7E1] border border-[#F3C4B7] text-[11px] font-semibold text-[#B23A1E]"
            >
              Immediate physical danger? Call emergency helpline <span className="font-mono underline">112</span> immediately.
            </div>
          )}

          {grievance.ai_auto_closed && (
            <div className="text-[11px] font-medium text-[#1C7A4C]">
              Simulated demo auto-close · Disputable anytime
            </div>
          )}

          {grievance.identity_hiding && (
            <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1E1E1C]">
              <SvgShieldSeal className="w-3.5 h-3.5 shrink-0" />
              <span>
                Identity Masked ({grievance.citizen_name_masked}) · Protected
                Intake
              </span>
            </div>
          )}

          {latestPolicyChange && (
            <div className="px-2.5 py-1.5 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA] text-[11px] space-y-0.5">
              <div className="font-semibold text-[#1E1E1C]">
                Policy Update History
              </div>
              <p className="text-[#2C3D3A]">{latestPolicyChange.summary}</p>
            </div>
          )}

          <div className="px-2.5 py-1.5 rounded-lg bg-[#F1EFEA]/60 border border-[#B2CFCB] flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="min-w-0">
              <a
                href={telegramTrackUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-[#1E1E1C] hover:underline"
              >
                Continue / Track on Telegram &rarr;
              </a>
              <div className="text-[10px] text-[#55544F] font-mono truncate">
                {telegramTrackCommand}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyTrackCommand}
              className="tactile-btn-secondary px-2 py-1 text-[10px] font-medium rounded-full whitespace-nowrap shrink-0"
            >
              {copiedTrack ? 'Copied /track' : 'Copy /track'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <a
              href={fullTraceUrl || tracePath(grievance.trace_id)}
              target="_blank"
              rel="noopener noreferrer"
              className="tactile-btn-primary px-3 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
            >
              {fullTraceUrl ? 'Open Public Trace (Anonymized)' : viewTraceLabel} &rarr;
            </a>
            {shareUrl && (manualCopy === shareUrl ? <input aria-label="Copy this public link" readOnly value={shareUrl}
              className="tactile-input w-full p-2 text-xs" autoFocus onFocus={e => e.target.select()} /> : <button
              type="button"
              onClick={handleCopyUrl}
              className="tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
            >
              {copied === shareUrl ? 'Public Link Copied' : fullTraceUrl ? 'Copy Public URL' : langsmithUrl ? 'Copy LangSmith link' : 'Copy Langfuse link'}
            </button>)}
            {langsmithUrl && (
              <a
                href={langsmithUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
              >
                LangGraph &rarr;
              </a>
            )}
            {langfuseUrl && (
              <a
                href={langfuseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
              >
                Langfuse &rarr;
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
