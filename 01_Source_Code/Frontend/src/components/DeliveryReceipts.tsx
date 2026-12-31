import type { OutboxMessage } from '../../../Other_Files/shared/types';

const labels: Record<OutboxMessage['delivery_status'], string> = {
  RECORDED: 'Internal only', PENDING: 'Queued', ACCEPTED: 'Accepted', PARTIAL: 'Partially accepted',
  FAILED: 'Failed', BLOCKED_REAL_CONTACT: 'Blocked', DELIVERED_TO_MOCK_OUTBOX: 'Simulation',
};

export function DeliveryStatus({ message }: { message: OutboxMessage }) {
  const status = message.delivery_status;
  const color = status === 'ACCEPTED' ? 'text-[#1C7A4C]'
    : status === 'BLOCKED_REAL_CONTACT' || status === 'FAILED' ? 'text-danger-ink'
    : status === 'PARTIAL' || status === 'PENDING' ? 'text-amber-900' : 'text-[#55544F]';
  return <span className={`font-semibold ${color}`}>
    {labels[status]}{message.auto_delivery?.attempts ? ' · Retry queued' : ''}
  </span>;
}

export function DeliveryReceipts({ message }: { message: OutboxMessage }) {
  const webhook = message.external_webhook_receipt;
  return <ul className="space-y-1 text-xs [overflow-wrap:anywhere]">
    {message.channel_receipts?.map(r => (
      <li key={`${r.channel}:${r.audience ?? 'operator'}`}>
        <span className="capitalize">{r.channel} · {r.audience ?? 'operator'}</span> · {r.target_masked} ·{' '}
        <strong className={r.ok ? 'text-[#1C7A4C]' : 'text-amber-900'}>{r.ok ? 'Accepted by provider' : 'Failed'}</strong>
        {r.http_status && ` · HTTP ${r.http_status}`}{r.error && ` · ${r.error}`}
      </li>
    ))}
    {webhook && <li>Webhook · {webhook.target_host} · {webhook.ok ? 'Accepted' : 'Failed'}
      {webhook.http_status && ` · HTTP ${webhook.http_status}`} · {webhook.latency_ms}ms{webhook.error && ` · ${webhook.error}`}
    </li>}
  </ul>;
}

export function RecentCaseDeliveries({ messages }: { messages: OutboxMessage[] }) {
  if (!messages.length) return null;
  return <details className="rounded-xl border border-[#D4DFDA] px-3 py-2 text-xs">
    <summary className="cursor-pointer font-medium">Recent outbox · <DeliveryStatus message={messages[0]} /></summary>
    <ol className="mt-2 divide-y divide-[#D4DFDA]">
      {messages.map(m => <li key={m.message_id} className="space-y-1 py-2 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <strong>{m.channel.replaceAll('_', ' ')}</strong>
          <DeliveryStatus message={m} />
        </div>
        <time dateTime={m.created_at} className="text-[#55544F]">{new Date(m.created_at).toLocaleString()}</time>
        <DeliveryReceipts message={m} />
      </li>)}
    </ol>
  </details>;
}
