import React, { useEffect, useState } from 'react';
import { ExternalLink, MessageSquareText, RefreshCw, Send } from 'lucide-react';
import { api } from '../api/client';

interface TelegramBotStatusView {
  active: boolean;
  can_mirror?: boolean;
  username: string | null;
  mode: 'polling' | 'webhook' | 'disabled';
  messages_handled: number;
  tickets_created: number;
  last_activity_at: string | null;
  last_error: string | null;
}

interface BotReplyItem {
  id: string;
  sender: 'user' | 'bot';
  text: string;
  buttons?: Array<{ text: string; callback_data: string }>;
}

interface TelegramIntegrationModalProps {
  open: boolean;
  onClose: () => void;
  onTicketsUpdated?: () => Promise<void>;
}

const SAMPLE_PROMPTS = [
  { label: 'Marathi Water', value: 'वाजिराबाद, नांदेड मध्ये पाण्याची पाईपलाईन फुटली आहे, कृपया दुरुस्त करा.' },
  { label: 'Missing Location', value: 'Streetlights are off in our lane since 3 days.' },
  { label: '/mytickets', value: '/mytickets' },
  { label: '/start', value: '/start' },
];

export const TelegramIntegrationModal: React.FC<TelegramIntegrationModalProps> = (props) =>
  props.open ? <TelegramPreview {...props} /> : null;

const TelegramPreview: React.FC<TelegramIntegrationModalProps> = ({
  onClose,
  onTicketsUpdated,
}) => {
  const [botStatus, setBotStatus] = useState<TelegramBotStatusView | null>(null);
  const [previewId] = useState(() => crypto.randomUUID());
  const [liveDelivery, setLiveDelivery] = useState(false);
  const [disabledReason, setDisabledReason] = useState<string>();
  const [tgTargetMasked, setTgTargetMasked] = useState<string | null>(null);
  const [messageInput, setMessageInput] = useState('');
  const [senderName, setSenderName] = useState('Telegram Citizen');
  const [mirrorToTelegram, setMirrorToTelegram] = useState(false);
  const [busy, setBusy] = useState<'pull' | 'send' | 'callback' | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [thread, setThread] = useState<BotReplyItem[]>([]);

  const loadBotStatus = async () => {
    try {
      const res = await api.getDeliveryAndStorageStatus();
      if (res.telegram_bot) setBotStatus(res.telegram_bot);
      const tgChannel = res.notifications?.channels?.find((c) => c.channel === 'telegram');
      setLiveDelivery(res.notifications?.live_delivery_enabled === true);
      setDisabledReason(res.notifications?.disabled_reason);
      setTgTargetMasked(tgChannel?.target_masked ?? null);
    } catch {
      setDisabledReason('Could not verify live delivery. Preview is available.');
    }
  };

  useEffect(() => {
    void loadBotStatus();
  }, []);

  const canMirror = liveDelivery && botStatus?.can_mirror === true && Boolean(tgTargetMasked);
  const botUsername = botStatus?.username || 'nyayaflowbot';
  const isConflict = Boolean(botStatus?.last_error?.includes('409'));

  const handlePullNow = async () => {
    setBusy('pull');
    setNotice(null);
    try {
      const res = await api.pollTelegramNow();
      setBotStatus(res.status);
      if (res.ok) {
        setNotice({
          ok: true,
          text:
            res.processed_count > 0
              ? `Fetched and processed ${res.processed_count} Telegram message(s).`
              : 'Connected to Telegram — no new unread messages waiting.',
        });
        if (res.processed_count > 0 && onTicketsUpdated) {
          await onTicketsUpdated();
        }
      } else {
        setNotice({
          ok: false,
          text: res.error || 'Could not pull messages from Telegram.',
        });
      }
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to poll Telegram updates.',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleSendInput = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = messageInput.trim();
    if (!clean || busy) return;
    setBusy('send');
    setNotice(null);
    setMirrorToTelegram(false);

    const userItem: BotReplyItem = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: clean,
    };
    setThread((prev) => [...prev, userItem]);

    try {
      const payload = {
        text: clean,
        sender_name: senderName.trim() || 'Telegram Citizen',
        preview_id: previewId,
        mirror_to_telegram: mirrorToTelegram && canMirror,
      };
      const res = await api.ingestTelegramMessage(payload);
      setBotStatus(res.status);
      setMessageInput('');

      const botItems: BotReplyItem[] = res.replies.map((r, idx) => ({
        id: `b-${Date.now()}-${idx}`,
        sender: 'bot',
        text: r.text,
        buttons: r.buttons,
      }));
      if (botItems.length > 0) {
        setThread((prev) => [...prev, ...botItems]);
      }
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Telegram bot could not process message.',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleInlineButton = async (callbackData: string) => {
    if (busy) return;
    setBusy('callback');
    setNotice(null);
    setMirrorToTelegram(false);
    try {
      const payload = {
        callback_data: callbackData,
        preview_id: previewId,
        mirror_to_telegram: mirrorToTelegram && canMirror,
      };
      const res = await api.triggerTelegramCallback(payload);
      setBotStatus(res.status);
      const botItems: BotReplyItem[] = res.replies.map((r, idx) => ({
        id: `cb-${Date.now()}-${idx}`,
        sender: 'bot',
        text: r.text,
        buttons: r.buttons,
      }));
      if (botItems.length > 0) {
        setThread((prev) => [...prev, ...botItems]);
      }
      setNotice({ ok: true, text: 'Preview updated. Live tickets are unchanged.' });
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Callback failed.',
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="telegram-integration-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0C0A09]/45 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl tactile-card bg-white rounded-2xl overflow-hidden shadow-2xl border border-[#DDD6CB]">
        <div className="px-5 py-3.5 bg-[#FAF8F5] border-b border-[#E7E2DA] flex items-center justify-between gap-3">
          <div>
            <h3
              id="telegram-integration-title"
              className="font-serif-editorial text-lg font-medium text-[#0C0A09]"
            >
              Telegram Two-Way <em className="italic font-normal">Integration</em>
            </h3>
            <p className="text-[11px] text-[#57534E]">
              Receive Marathi, Hindi &amp; English citizen complaints via @{botUsername} and push live updates
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tactile-btn-secondary px-2.5 py-1 text-xs rounded-lg"
          >
            Close
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[86vh] overflow-y-auto text-xs">
          {/* Status & Sync Bar */}
          <div className="p-3.5 rounded-xl bg-[#FAF8F5] border border-[#E7E2DA] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 font-semibold text-[#0C0A09]">
                  <MessageSquareText className="w-4 h-4 text-[#0F766E]" />
                  <span>@{botUsername}</span>
                  <span
                    className={`font-mono text-[10px] ${
                      botStatus?.active && !isConflict
                        ? 'text-[#1C7A4C]'
                        : isConflict
                        ? 'text-[#B45309]'
                        : 'text-[#777169]'
                    }`}
                  >
                    {botStatus?.active
                      ? isConflict
                        ? 'POLLING CONFLICT (409)'
                        : `${botStatus.mode.toUpperCase()} LIVE`
                      : 'DISABLED'}
                  </span>
                </div>
                <div className="font-mono text-[10px] text-[#57534E] tabular-nums">
                  {botStatus?.messages_handled ?? 0} messages handled ·{' '}
                  {botStatus?.tickets_created ?? 0} tickets filed
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={`https://t.me/${botUsername}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tactile-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium rounded-lg"
                >
                  <span>Open Bot</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
                <button
                  type="button"
                  disabled={busy !== null || !liveDelivery || botStatus?.mode !== 'polling'}
                  onClick={handlePullNow}
                  className="tactile-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium rounded-lg disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${busy === 'pull' ? 'animate-spin' : ''}`} />
                  <span>{busy === 'pull' ? 'Checking...' : 'Pull Messages'}</span>
                </button>
              </div>
            </div>

            {botStatus?.last_error && (
              <div className="px-2.5 py-1.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-[11px] text-[#7A4F08]">
                {botStatus.last_error}
              </div>
            )}
          </div>

          {notice && (
            <div
              role="status"
              className={`px-3 py-2 rounded-xl border text-xs ${
                notice.ok
                  ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#1C7A4C]'
                  : 'bg-[#FEF2F2] border-[#FECACA] text-[#B23A1E]'
              }`}
            >
              {notice.text}
            </div>
          )}

          {/* Temporary conversation, separate from the live inbox. */}
          <form onSubmit={handleSendInput} className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#0C0A09]">
                Preview a Telegram conversation
              </span>
              {canMirror && (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-[#57534E] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mirrorToTelegram}
                    disabled={busy !== null}
                    onChange={(e) => setMirrorToTelegram(e.target.checked)}
                    className="accent-[#1C1917]"
                  />
                  <span>Mirror next reply to private operator {tgTargetMasked}</span>
                </label>
              )}
            </div>

            <p className="text-[11px] text-[#57534E]">
              Confirming creates a temporary sample ticket. Closing this preview starts a new conversation.
              {canMirror ? ' Mirroring sends text only and resets after each action.' :
                ` Mirroring unavailable. ${disabledReason ?? 'Live delivery and a private operator chat are required.'}`}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder="Citizen name"
                className="px-3 py-2 text-xs tactile-input rounded-xl"
              />
              <div className="sm:col-span-2 flex flex-wrap gap-1.5 items-center">
                {SAMPLE_PROMPTS.map((sample) => (
                  <button
                    key={sample.label}
                    type="button"
                    onClick={() => setMessageInput(sample.value)}
                    className="px-2.5 py-1 text-[11px] rounded-lg border border-[#DDD6CB] bg-[#FAF8F5] hover:bg-[#F1ECE2] text-[#292524]"
                  >
                    {sample.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={messageInput}
                onChange={(e) => setMessageInput(e.target.value)}
                placeholder="Type grievance or /mytickets, /track GRV-..., /ask GRV-... <question>"
                className="flex-1 px-3 py-2 text-xs tactile-input rounded-xl"
              />
              <button
                type="submit"
                disabled={busy !== null || !messageInput.trim()}
                className="tactile-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl whitespace-nowrap disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{busy === 'send' ? 'Processing...' : mirrorToTelegram && canMirror ? 'Preview & mirror' : 'Preview'}</span>
              </button>
            </div>
          </form>

          {/* Interactive Conversation & Confirmation Thread */}
          {thread.length > 0 && (
            <div className="space-y-2.5 pt-1 border-t border-[#E7E2DA]">
              <div className="text-[11px] font-semibold text-[#57534E]">
                Preview conversation
              </div>
              <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                {thread.map((item) => (
                  <div
                    key={item.id}
                    className={`p-3 rounded-xl border text-xs ${
                      item.sender === 'user'
                        ? 'bg-[#FAF8F5] border-[#E7E2DA] ml-8'
                        : 'bg-white border-[#DDD6CB] mr-6'
                    }`}
                  >
                    <div className="text-[10px] font-mono text-[#777169] mb-1">
                      {item.sender === 'user' ? senderName : `@${botUsername}`}
                    </div>
                    <pre className="whitespace-pre-wrap font-sans leading-relaxed text-[#0C0A09]">
                      {item.text}
                    </pre>
                    {item.buttons && item.buttons.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2.5 pt-2 border-t border-[#F0EBE1]">
                        {item.buttons.map((btn) => (
                          <button
                            key={btn.callback_data}
                            type="button"
                            disabled={busy !== null}
                            onClick={() => handleInlineButton(btn.callback_data)}
                            className="tactile-btn-secondary px-3 py-1 text-[11px] font-medium rounded-lg hover:bg-[#FAF8F5] disabled:opacity-50"
                          >
                            {btn.text}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
