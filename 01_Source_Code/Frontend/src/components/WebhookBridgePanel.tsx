import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import type {
  ChannelDeliveryReceipt,
  ExternalWebhookReceipt,
  NotificationChannelsStatus,
  PersistenceStatusInfo,
  WebhookBridgeConfig,
} from '../../../Other_Files/shared/types';
import { SvgChevron, SvgShieldSeal } from './icons/BespokeIcons';
import { ManualAlertModal } from './ManualAlertModal';
import { TelegramIntegrationModal } from './TelegramIntegrationModal';

interface WebhookBridgePanelProps {
  onConfigUpdated?: () => Promise<void>;
  readOnly: boolean;
}

export const WebhookBridgePanel: React.FC<WebhookBridgePanelProps> = ({ onConfigUpdated, readOnly }) => {
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<WebhookBridgeConfig | null>(null);
  const [notifications, setNotifications] = useState<NotificationChannelsStatus | null>(null);
  const [persistence, setPersistence] = useState<PersistenceStatusInfo | null>(null);
  const [telegramBot, setTelegramBot] = useState<{
    active: boolean;
    username: string | null;
    messages_handled: number;
    tickets_created: number;
  } | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [enabledInput, setEnabledInput] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pinging, setPinging] = useState(false);
  const [testingChannels, setTestingChannels] = useState(false);
  const [syncingSupabase, setSyncingSupabase] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastReceipt, setLastReceipt] = useState<ExternalWebhookReceipt | null>(null);
  const [channelReceipts, setChannelReceipts] = useState<ChannelDeliveryReceipt[]>([]);
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  const loadStatus = async () => {
    try {
      const res = await api.getDeliveryAndStorageStatus();
      setUnavailable(false);
      setConfig(res.webhook_bridge ?? null);
      setUrlInput(res.webhook_bridge?.target_url ?? '');
      setEnabledInput(!!res.webhook_bridge?.enabled);
      setNotifications(res.notifications);
      setPersistence(res.persistence);
      if (res.telegram_bot) setTelegramBot(res.telegram_bot);
    } catch {
      setUnavailable(true);
    }
  };

  useEffect(() => {
    void loadStatus();
  }, [readOnly]);

  const handleSave = async (nextEnabled?: boolean) => {
    setSaving(true);
    setFeedback(null);
    const desiredEnabled = typeof nextEnabled === 'boolean' ? nextEnabled : enabledInput;
    try {
      const res = await api.saveWebhookBridge({
        enabled: desiredEnabled,
        target_url: desiredEnabled ? urlInput.trim() || null : config?.target_url ?? null,
      });
      setConfig(res.config);
      setEnabledInput(res.config.enabled);
      setUrlInput(res.config.target_url ?? '');
      setLastReceipt(null);
      setFeedback({
        ok: true,
        text: res.config.enabled
          ? `Saved ${new URL(res.config.target_url!).host}. ${live ? 'Eligible workflow events will be forwarded.' : 'External delivery is paused.'}`
          : 'Webhook forwarding paused. Operator channel settings are unchanged.',
      });
      void onConfigUpdated?.().catch(() => {});
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Could not save webhook URL.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestPing = async () => {
    setPinging(true);
    setFeedback(null);
    try {
      const res = await api.testWebhookBridge();
      setConfig(res.config);
      setLastReceipt(res.receipt);
      if (res.receipt?.ok) {
        setFeedback({
          ok: true,
          text: `${res.receipt.target_host} accepted the test ping (HTTP ${res.receipt.http_status} in ${res.receipt.latency_ms}ms).`,
        });
      } else {
        setFeedback({
          ok: false,
          text: `Test ping failed (${res.receipt?.error || 'no response'}).`,
        });
      }
      void onConfigUpdated?.().catch(() => {});
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Test ping failed.',
      });
    } finally {
      setPinging(false);
    }
  };

  const handleTestLiveChannels = async () => {
    setTestingChannels(true);
    setChannelReceipts([]);
    setFeedback(null);
    try {
      const res = await api.testNotificationChannels();
      setChannelReceipts(res.receipts);
      setNotifications(res.notifications);
      const okCount = res.receipts.filter((r) => r.ok).length;
      setFeedback({
        ok: okCount > 0 && okCount === res.receipts.length,
        text: `Providers accepted ${okCount} of ${res.receipts.length} test alerts. See the receipts below.`,
      });
      void onConfigUpdated?.().catch(() => {});
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Live channel test failed.',
      });
    } finally {
      setTestingChannels(false);
    }
  };

  const handleSyncSupabase = async () => {
    setSyncingSupabase(true);
    setFeedback(null);
    try {
      const res = await api.syncHistoryToSupabase();
      setPersistence(res.persistence);
      setFeedback({
        ok: true,
        text: `Synced ${res.synced} case history rows (${res.with_vectors} with 1536-dim vectors) to Supabase pgvector.`,
      });
      if (onConfigUpdated) await onConfigUpdated();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Supabase sync failed.',
      });
    } finally {
      setSyncingSupabase(false);
    }
  };

  const liveChannelCount = notifications?.channels.filter((c) => c.configured).length ?? 0;
  const live = !unavailable && !readOnly && !!notifications?.live_delivery_enabled;
  const storageLabel =
    !persistence || unavailable ? '' : persistence.mode === 'supabase'
      ? 'POSTGRESQL'
      : persistence?.mode === 'sqlite'
      ? 'LOCAL SQLITE'
      : 'IN-MEMORY';

  return (
    <div className="tactile-card rounded-2xl overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-4 py-3 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#F4F3F0] transition-colors"
      >
        <div className="flex flex-wrap items-center gap-2">
          <SvgShieldSeal className="w-4 h-4 text-[#1E1E1C] shrink-0" />
          <span className="font-semibold text-[#1E1E1C]">
            Alert channels, webhooks &amp; storage
          </span>
          <span className="font-mono font-semibold text-[11px] text-[#1C7A4C]">
            {storageLabel}
          </span>
          <span
            className={`font-mono font-semibold text-[11px] ${
              live && (config?.enabled || liveChannelCount > 0) ? 'text-[#1C7A4C]' : 'text-[#55544F]'
            }`}
          >
            {unavailable ? 'STATUS UNAVAILABLE' : !notifications ? 'CHECKING…' : !live ? 'DELIVERY PAUSED' : liveChannelCount > 0
              ? `${liveChannelCount} LIVE CHANNEL${liveChannelCount > 1 ? 'S' : ''}`
              : config?.enabled
              ? 'WEBHOOK ACTIVE'
              : 'INTERNAL ONLY'}
          </span>
        </div>
        <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F]">
          <span>{open ? 'Collapse' : 'Inspect & Configure'}</span>
          <SvgChevron open={open} className="w-3.5 h-3.5" />
        </div>
      </button>

      {open && (
        <div className="p-4 pt-3 border-t border-[#D4DFDA] bg-[#F4F3F0]/60 space-y-4 text-xs">
          {unavailable && <p role="alert">Could not check delivery settings. <button type="button" className="underline" onClick={() => void loadStatus()}>Retry</button></p>}
          {/* Durable Storage Status (SQLite built-in + Supabase pgvector ready) */}
          {persistence && (
            <div className="p-3 rounded-xl bg-white border border-[#D4DFDA] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-semibold text-[#1E1E1C]">
                    Storage:{' '}
                    <span className="font-mono text-[#1C7A4C]">{storageLabel}</span>
                  </div>
                  <div className="text-[11px] text-[#55544F]">
                    {persistence.mode === 'supabase'
                      ? 'Cases, audit logs and outbox receipts are saved in the shared database.'
                      : persistence.mode === 'sqlite'
                      ? 'Cases and outbox jobs use a local SQLite file. Retain the file across deployments or use a shared PostgreSQL database.'
                      : 'Running in ephemeral memory mode.'}
                  </div>
                </div>
                {persistence.supabase_configured && (
                  <button
                    type="button"
                    disabled={syncingSupabase || readOnly}
                    onClick={handleSyncSupabase}
                    className="tactile-btn-secondary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap disabled:opacity-50"
                  >
                    {syncingSupabase ? 'Syncing...' : 'Sync historical examples to pgvector'}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-3 font-mono tabular-nums text-[10px] text-[#55544F] pt-1 border-t border-[#E8EFEA]">
                <span>grievances={persistence.persisted_counts.grievances}</span>
                <span>incidents={persistence.persisted_counts.incidents}</span>
                <span>audit_logs={persistence.persisted_counts.audit_logs}</span>
                <span>outbox={persistence.persisted_counts.outbox}</span>
                <span>vectors={persistence.persisted_counts.embeddings}</span>
              </div>
            </div>
          )}

          {/* Server-Side Env Live Channels (Telegram / Email / WhatsApp) */}
          {notifications && (
            <div className="p-3 rounded-xl bg-white border border-[#D4DFDA] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-semibold text-[#1E1E1C]">
                    Operator alerts
                  </div>
                  <div className="text-[11px] text-[#55544F]">
                    Eligible work orders and workflow alerts go to the configured operators below. The channel test sends a real message to each ready destination.
                  </div>
                  {notifications.disabled_reason && <p className="mt-1 text-amber-900" role="status">{notifications.disabled_reason}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setManualModalOpen(true)}
                    className="tactile-btn-primary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap"
                  >
                    Send Manual Alert
                  </button>
                  <button
                    type="button"
                    onClick={() => setTelegramModalOpen(true)}
                    className="tactile-btn-secondary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap"
                  >
                    Telegram Input &amp; Sync
                  </button>
                  <button
                    type="button"
                    disabled={testingChannels || !live || !notifications.manual_alerts_enabled}
                    onClick={handleTestLiveChannels}
                    className="tactile-btn-secondary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap disabled:opacity-50"
                  >
                    {testingChannels ? 'Sending...' : 'Send Live Channel Test'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                {notifications.channels.map((ch) => (
                  <div
                    key={ch.channel}
                    className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA] space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[11px] text-[#1E1E1C]">{ch.label}</span>
                      <span
                        className={`font-mono text-[10px] font-semibold ${
                          ch.configured ? 'text-[#1C7A4C]' : 'text-[#55544F]'
                        }`}
                      >
                        {ch.configured ? live ? 'READY' : 'PAUSED' : 'SETUP NEEDED'}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-[#55544F] [overflow-wrap:anywhere]">
                      {ch.configured ? ch.target_masked : `Set ${(ch.missing_env_vars ?? ch.env_vars).join(', ')}`}
                      {ch.channel === 'telegram' && telegramBot?.active && <p>
                        {telegramBot.username ? `@${telegramBot.username}` : 'Bot active'} · {telegramBot.tickets_created} tickets
                      </p>}
                    </div>
                  </div>
                ))}
              </div>

              {channelReceipts.length > 0 && (
                <div className="space-y-1 pt-1">
                  {channelReceipts.map((r) => (
                    <div
                      key={`${r.channel}-${r.dispatched_at}`}
                      className="px-2.5 py-1.5 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA] font-mono text-[10px] text-[#2C3D3A]"
                    >
                      {r.channel} · {r.ok ? 'Accepted' : 'Failed'} · {r.target_masked}
                      {r.http_status && ` · HTTP ${r.http_status}`} · {r.latency_ms}ms
                      {r.error && ` · ${r.error}`}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {config && <div className="p-3 rounded-xl bg-white border border-[#D4DFDA] space-y-2.5">
            <p className="text-[11px] text-[#55544F] leading-relaxed">
              <strong className="text-[#1E1E1C]">Workflow webhook · {config.enabled && live ? 'Active' : 'Paused'}</strong><br />
              Forward redacted work orders and workflow alerts to an approved public HTTPS endpoint. Protected and example cases stay internal.
            </p>

            <div className="space-y-2">
              <label
                htmlFor="webhook-bridge-url"
                className="block text-[11px] font-medium text-[#1E1E1C]"
              >
                HTTPS webhook URL
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="webhook-bridge-url"
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://example.org/work-orders"
                  className="flex-1 px-3 py-2 text-xs font-mono tactile-input rounded-xl"
                />
                <button
                  type="button"
                  disabled={saving || pinging || readOnly || !urlInput.trim()}
                  onClick={() => handleSave(true)}
                  className="tactile-btn-primary px-3.5 py-2 text-xs font-medium rounded-full whitespace-nowrap disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save & Enable'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={pinging || saving || !live || !config.enabled || !config.target_url || config.target_url !== urlInput.trim()}
                  onClick={handleTestPing}
                  className="tactile-btn-secondary px-3 py-1.5 text-xs font-medium rounded-full whitespace-nowrap disabled:opacity-50"
                >
                  {pinging ? 'Sending Ping...' : 'Send Test Ping'}
                </button>
                {config?.enabled && (
                  <button
                    type="button"
                    disabled={saving || pinging}
                    onClick={() => handleSave(false)}
                    className="tactile-btn-secondary px-3 py-1.5 text-xs font-medium rounded-full whitespace-nowrap"
                  >
                    Pause Forwarding
                  </button>
                )}
              </div>

              {config?.last_delivery_at && (
                <span className="font-mono tabular-nums text-[10px] text-[#55544F]">
                  Last: {config.last_delivery_status ? `HTTP ${config.last_delivery_status}` : 'ERR'}{' '}
                  · {config.last_latency_ms ?? 0}ms
                </span>
              )}
            </div>
          </div>}

          {feedback && (
            <div
              role="status"
              className={`px-3 py-2 rounded-xl border text-[11px] ${
                feedback.ok
                  ? 'bg-[#DDF1E5] border-[#BFE3CD] text-[#1C7A4C]'
                  : 'bg-[#FBE7E1] border-[#F3C4B7] text-[#B23A1E]'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {lastReceipt && (
            <div className="p-2.5 rounded-xl bg-white border border-[#D4DFDA] font-mono text-[10px] text-[#2C3D3A]">
              host={lastReceipt.target_host} · status={lastReceipt.http_status ?? 'ERR'} · latency=
              {lastReceipt.latency_ms}ms · pii_redacted=true
            </div>
          )}
        </div>
      )}
      <ManualAlertModal
        open={manualModalOpen}
        readOnly={readOnly}
        onClose={() => setManualModalOpen(false)}
        onSent={async () => {
          await loadStatus();
          if (onConfigUpdated) await onConfigUpdated();
        }}
      />
      <TelegramIntegrationModal
        open={telegramModalOpen}
        onClose={() => setTelegramModalOpen(false)}
        onTicketsUpdated={async () => {
          await loadStatus();
          if (onConfigUpdated) await onConfigUpdated();
        }}
      />
    </div>
  );
};
