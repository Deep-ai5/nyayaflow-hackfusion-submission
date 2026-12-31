import React, { useState } from 'react';
import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import type { ExternalTraceLinks, ObservabilityPlatformStatus } from '../../../Other_Files/shared/types';
import { buildPublicTraceUrl, publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl';

interface PublicTraceLinksBannerProps {
  traceId: string;
  externalTraces?: ExternalTraceLinks | null;
  observability?: ObservabilityPlatformStatus | null;
  onSyncLinks?: (traceId: string) => Promise<void>;
  onOpenLocalTrace?: (traceId: string) => void;
  compact?: boolean;
}

export const PublicTraceLinksBanner: React.FC<PublicTraceLinksBannerProps> = ({
  traceId,
  externalTraces,
  observability,
  onSyncLinks,
  onOpenLocalTrace,
  compact = false,
}) => {
  const [copiedKey, setCopiedKey] = useState<'portal' | 'langsmith' | 'langfuse' | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);

  const publicAppOrigin = observability?.public_app_url;
  const publicPortalUrl = buildPublicTraceUrl(traceId, {
    explicitPublicUrl: publicAppOrigin,
  });

  const langsmithUrl = publicLangsmithUrl(externalTraces?.langsmith?.trace_url);
  const langfuseUrl = externalTraces?.langfuse?.trace_url || null;

  const langsmithConfigured = externalTraces?.langsmith?.configured;
  const langfuseConfigured = externalTraces?.langfuse?.configured;

  const langsmithIsPublicShare = Boolean(langsmithUrl);
  const langfuseIsProjectScoped = Boolean(langfuseUrl && langfuseUrl.includes('/project/'));

  const handleCopy = async (key: 'portal' | 'langsmith' | 'langfuse', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(null);
    }
  };

  const handleSync = async () => {
    if (!onSyncLinks || syncing) return;
    setSyncing(true);
    setSyncFailed(false);
    try {
      await onSyncLinks(traceId);
    } catch {
      setSyncFailed(true);
    } finally {
      setSyncing(false);
    }
  };

  const needsSync =
    (langsmithConfigured && !langsmithIsPublicShare) ||
    (langfuseConfigured && !langfuseIsProjectScoped);

  return (
    <div
      aria-label="Public verification and observability links"
      className={`rounded-2xl border border-[#DCD9D2] bg-[#F4F3F0] ${
        compact ? 'p-3 space-y-2' : 'p-4 space-y-3'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[#1E1E1C]">
            Audit page and provider links
          </div>
          <p className="text-[11px] text-[#55544F] leading-snug">
            The audit page requires no sign-in. Provider links may require project access.
          </p>
        </div>

        {syncFailed && <span role="alert" className="text-xs text-red-800">Sync failed. Refresh the case and retry.</span>}
        {onSyncLinks && needsSync && (
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            className="tactile-btn-secondary inline-flex items-center gap-1.5 px-3 py-1 text-[11px] font-medium rounded-full whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{syncing ? 'Syncing…' : 'Sync provider links'}</span>
          </button>
        )}
      </div>

      <div className={`grid gap-2 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-3'}`}>
        {/* 1. Public Unauthenticated App Trace Link (ais-pre) */}
        <div className="bg-white border border-[#D4DFDA] rounded-xl p-2.5 flex flex-col justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#1E1E1C]">
                Public Audit Page
              </span>
              <span className="font-mono text-[10px] font-semibold text-[#1C7A4C]">
                OPEN ACCESS
              </span>
            </div>
            <div className="font-mono text-[10px] text-[#55544F] truncate" title={publicPortalUrl}>
              {publicPortalUrl}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {onOpenLocalTrace ? (
              <button
                type="button"
                onClick={() => onOpenLocalTrace(traceId)}
                className="flex-1 tactile-btn-primary inline-flex items-center justify-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
              >
                <span>Open Public Trace</span>
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </button>
            ) : (
              <a
                href={publicPortalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 tactile-btn-primary inline-flex items-center justify-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
              >
                <span>Open Public Link</span>
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              onClick={() => void handleCopy('portal', publicPortalUrl)}
              aria-label="Copy public trace URL"
              className="tactile-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
            >
              {copiedKey === 'portal' ? (
                <>
                  <Check className="w-3 h-3 text-[#1C7A4C]" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* 2. Public LangGraph / LangSmith Run */}
        <div className="bg-white border border-[#D4DFDA] rounded-xl p-2.5 flex flex-col justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#1E1E1C]">
                LangSmith
              </span>
              <span
                className={`font-mono text-[10px] font-semibold ${
                  langsmithIsPublicShare
                    ? 'text-[#1C7A4C]'
                    : langsmithConfigured
                    ? 'text-[#1E1E1C]'
                    : 'text-[#55544F]'
                }`}
              >
                {langsmithIsPublicShare
                  ? 'PUBLIC LINK'
                  : langsmithConfigured
                  ? externalTraces?.langsmith?.status ?? 'PENDING'
                  : 'STANDBY'}
              </span>
            </div>
            <div
              className="font-mono text-[10px] text-[#55544F] truncate"
              title={langsmithUrl || 'LangSmith share link'}
            >
              {langsmithUrl ||
                (langsmithConfigured
                  ? 'No share link recorded'
                  : 'Unavailable for this trace')}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {langsmithUrl ? (
              <>
                <a
                  href={langsmithUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 tactile-btn-primary inline-flex items-center justify-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
                >
                  <span>Open LangSmith</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopy('langsmith', langsmithUrl)}
                  aria-label="Copy LangSmith URL"
                  className="tactile-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
                >
                  {copiedKey === 'langsmith' ? (
                    <>
                      <Check className="w-3 h-3 text-[#1C7A4C]" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </>
            ) : onSyncLinks && langsmithConfigured && (
              <button
                type="button"
                disabled={!onSyncLinks || syncing || !langsmithConfigured}
                onClick={() => void handleSync()}
                className="w-full tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full disabled:opacity-60 whitespace-nowrap"
              >
                {syncing ? 'Generating…' : 'Generate LangSmith link'}
              </button>
            )}
          </div>
        </div>

        {/* 3. Public Langfuse Trace */}
        <div className="bg-white border border-[#D4DFDA] rounded-xl p-2.5 flex flex-col justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#1E1E1C]">
                Langfuse
              </span>
              <span
                className={`font-mono text-[10px] font-semibold ${
                  langfuseIsProjectScoped
                    ? 'text-[#1C7A4C]'
                    : langfuseConfigured
                    ? 'text-[#1E1E1C]'
                    : 'text-[#55544F]'
                }`}
              >
                {langfuseIsProjectScoped
                  ? 'PROJECT LINK'
                  : langfuseConfigured
                  ? externalTraces?.langfuse?.status ?? 'PENDING'
                  : 'STANDBY'}
              </span>
            </div>
            <div
              className="font-mono text-[10px] text-[#55544F] truncate"
              title={langfuseUrl || 'Langfuse public trace link'}
            >
              {langfuseUrl ||
                (langfuseConfigured
                  ? 'No project link recorded'
                  : 'Unavailable for this trace')}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {langfuseUrl ? (
              <>
                <a
                  href={langfuseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 tactile-btn-primary inline-flex items-center justify-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
                >
                  <span>Open Langfuse</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopy('langfuse', langfuseUrl)}
                  aria-label="Copy Langfuse project URL"
                  className="tactile-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
                >
                  {copiedKey === 'langfuse' ? (
                    <>
                      <Check className="w-3 h-3 text-[#1C7A4C]" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </>
            ) : onSyncLinks && langfuseConfigured && (
              <button
                type="button"
                disabled={!onSyncLinks || syncing || !langfuseConfigured}
                onClick={() => void handleSync()}
                className="w-full tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full disabled:opacity-60 whitespace-nowrap"
              >
                {syncing ? 'Exporting…' : 'Generate Langfuse link'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
