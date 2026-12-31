import { createHash } from 'node:crypto';
import { exampleCase, needsApproval } from '../../../Other_Files/shared/caseProgress.ts';
import type { ChannelDeliveryReceipt, Grievance, OutboxMessage, WebhookBridgeConfig } from '../../../Other_Files/shared/types.ts';
import type { NyayaFlowStore } from '../db/store.ts';
import { persistence } from '../db/persistence.ts';
import { pgRepository } from '../db/pgRepository.ts';
import { RetryJobAt } from '../db/supabaseSyncWorker.ts';
import { orderKey } from '../workflow/cases.ts';
import { localOnlyCase } from '../workflow/privacy.ts';
import {
  channelDestinationFingerprint,
  citizenSessionFingerprint,
  dispatchToConfiguredChannels,
  getNotificationChannelStatus,
  liveDeliveryEnabled,
  receiptStatus,
} from './notificationChannels.ts';
import { dispatchToOptInWebhook } from './webhookBridge.ts';

const maxAttempts = 5;
const retryDelay = (attempts: number) => 1000 * 2 ** attempts;

function webhookFingerprint(bridge: WebhookBridgeConfig) {
  return bridge.enabled && bridge.target_url
    ? createHash('sha256').update(bridge.target_url).digest('hex') : undefined;
}

// Snapshot the permitted routes at creation. Never use a directory address,
// outbox recipient, or any field of the event payload as a provider target.
export function planDelivery(store: NyayaFlowStore, message: OutboxMessage, g?: Grievance): OutboxMessage['auto_delivery'] {
  if (persistence.deliverySuppressed || store.autonomyMode === 'READ_ONLY' || !liveDeliveryEnabled() ||
      message.delivery_status !== 'RECORDED' || message.channel_receipts || !g || g.id !== message.grievance_id ||
      exampleCase(g) || localOnlyCase(g)) return;

  const plan: NonNullable<OutboxMessage['auto_delivery']> = {
    channels: [], attempts: 0, next_attempt_at: new Date().toISOString(),
  };
  if (message.channel === 'CITIZEN_NOTICE') {
    // Web reporters see the event in their ticket. Operator inboxes are never
    // a substitute for a citizen's own private Telegram conversation.
    const fingerprint = citizenSessionFingerprint(g.citizen_session_id);
    if (!fingerprint || !process.env.TELEGRAM_BOT_TOKEN?.trim()) return;
    plan.citizen_telegram = true;
    plan.citizen_telegram_fingerprint = fingerprint;
  } else {
    const workflow = message.channel === 'WORK_ORDER' || message.channel === 'WORKFLOW_ALERT';
    if (workflow) plan.webhook_fingerprint = webhookFingerprint(store.webhookBridge);
    plan.channels = getNotificationChannelStatus().channels
      .filter(c => c.configured && (workflow || c.channel.toUpperCase() === message.channel))
      .map(c => c.channel);
    if (!plan.channels.length && !plan.webhook_fingerprint) return;
    const fingerprints: Partial<Record<ChannelDeliveryReceipt['channel'], string>> = {};
    for (const channel of plan.channels) {
      const fingerprint = channelDestinationFingerprint(channel);
      if (fingerprint) fingerprints[channel] = fingerprint;
    }
    if (Object.keys(fingerprints).length) plan.destination_fingerprints = fingerprints;
  }
  return plan;
}

function eligible(store: NyayaFlowStore, message: OutboxMessage, g: Grievance) {
  if (persistence.deliverySuppressed || !liveDeliveryEnabled() || store.autonomyMode === 'READ_ONLY' ||
      g.id !== message.grievance_id || localOnlyCase(g) || exampleCase(g) ||
      store.departments.get(g.department_id ?? '')?.is_real_contact) return false;
  const data = message.payload;
  if (('grievance_id' in data && data.grievance_id !== g.id) ||
      ('department_id' in data && data.department_id !== g.department_id) ||
      ('category_id' in data && data.category_id !== g.category_id)) return false;
  if (message.channel === 'WORK_ORDER') {
    // A case can leave and return to the same department. Workflow orders
    // encode the assignment in their key; policy migrations use explicit keys.
    const key = message.idempotency_key;
    if (key.startsWith(`${g.id}-WORK-ORDER`) && key !== orderKey(g)) return false;
    if (g.superseded_work_orders?.includes(key) || (g.active_work_order_key && g.active_work_order_key !== key) ||
        ('work_order_key' in data && data.work_order_key !== key)) return false;
    return !!g.department_id && data.department_id === g.department_id && !needsApproval(g) &&
      !g.workflow?.missing.length && !g.missing_fields?.length && !g.workflow?.confirmation && g.status !== 'RESOLVED';
  }
  if (message.channel === 'WORKFLOW_ALERT') {
    if (data.event === 'HANDOFF_LOOP_ESCALATED') {
      const task = g.tasks?.find(t => t.task_id === data.task_id);
      return !!task && task.owner === data.assigned_owner && task.status === 'ESCALATED';
    }
    if (data.event === 'GRIEVANCE_ESCALATED') return !!g.escalation && g.escalation.owner === data.new_owner;
    if (data.event === 'NEEDS_HUMAN_INTERVENTION') return !!g.escalation && g.escalation.owner === data.owner;
  }
  return true;
}

export async function currentCaseForDelivery(store: NyayaFlowStore, id: string) {
  const g = persistence.mode === 'memory' ? store.grievances.get(id) : await persistence.fetchRecordById<Grievance>(id);
  return g?.id === id ? g : null;
}

function retryable(r: { ok: boolean; http_status: number | null; target_host?: string }) {
  if (r.target_host === 'blocked') return false;
  return !r.ok && (r.http_status === null || r.http_status === 408 || r.http_status === 429 || r.http_status >= 500);
}

function withheldReceipt(
  channel: ChannelDeliveryReceipt['channel'],
  error: string,
  audience?: ChannelDeliveryReceipt['audience'],
): ChannelDeliveryReceipt {
  return {
    channel, ...(audience ? { audience } : {}), ok: false, http_status: 403, latency_ms: 0,
    target_masked: 'withheld', dispatched_at: new Date().toISOString(), error,
  };
}

/** Execute one committed event. A retry re-reads receipts, never a stale job payload. */
async function attemptDelivery(store: NyayaFlowStore, message: OutboxMessage): Promise<OutboxMessage | undefined> {
  const plan = message.auto_delivery;
  if (!plan || message.delivery_status === 'BLOCKED_REAL_CONTACT' || persistence.deliverySuppressed) return;
  // A prior provider response may have survived a failed database write in
  // this worker. Repair the row before another claim can repeat that send.
  const local = store.outboxByKey.get(message.idempotency_key);
  if (local?.message_id === message.message_id && local.updated_at &&
      (!message.updated_at || local.updated_at > message.updated_at)) {
    await persistence.runInTransactionAsync(() => persistence.persistOutboxMessage(local));
    return local;
  }
  await store.syncFromSharedDbIfStale(0, true);
  const g = await currentCaseForDelivery(store, message.grievance_id);
  if (!g) throw new Error('Committed alert case unavailable');
  const receipts = new Map((message.channel_receipts ?? []).map(r => [r.channel, r]));
  const bridge = store.webhookBridge;
  const deliveryConfig = { ...bridge };
  let webhook = message.external_webhook_receipt;
  let retry = false;
  let webhookSent = false;
  if (eligible(store, message, g)) {
    const data = message.payload;
    const title = typeof data.event === 'string' ? data.event.replaceAll('_', ' ') : 'Work order';
    const summary = typeof data.summary === 'string' ? data.summary : typeof data.message === 'string'
      ? data.message : `${g.subcategory_name} · ${g.taluka} · ${g.priority_band}`;
    const pending: ChannelDeliveryReceipt['channel'][] = [];
    for (const key of plan.channels) {
      const existing = receipts.get(key);
      if (existing?.ok) continue;
      // Alerts created before destination snapshots existed remain deliverable.
      const expected = plan.destination_fingerprints?.[key];
      const current = channelDestinationFingerprint(key);
      if (expected && expected !== current) {
        // The recipient changed while this alert was pending. Never redirect an
        // old case event to the new inbox; leave a clear terminal receipt.
        if (!existing || retryable(existing)) {
          receipts.set(key, withheldReceipt(key, 'Destination changed while this alert was pending.'));
        }
        continue;
      }
      if (!existing || retryable(existing)) pending.push(key);
    }
    const webhookTarget = webhookFingerprint(bridge);
    const webhookChanged = !!plan.webhook_fingerprint && plan.webhook_fingerprint !== webhookTarget;
    if (webhookChanged && (!webhook || retryable(webhook))) {
      webhook = {
        target_host: 'withheld', http_status: 403, latency_ms: 0, ok: false,
        dispatched_at: new Date().toISOString(),
        error: 'Webhook destination changed while this alert was pending.',
      };
    }
    const sendWebhook = !!plan.webhook_fingerprint && !webhookChanged &&
      (!webhook || retryable(webhook));
    const [external, channels] = await Promise.all([
      sendWebhook ? dispatchToOptInWebhook(deliveryConfig, {
        message_id: message.message_id, idempotency_key: message.idempotency_key,
        grievance_id: g.id, channel: message.channel,
        // Only include the operational fields. Approval proposals and case
        // events can also contain masked contacts, personal notes and photos.
        data: { event: typeof data.event === 'string' ? data.event : 'WORK_ORDER', grievance_id: g.id, department_id: g.department_id,
          status: g.status, priority_band: g.priority_band, due_at: g.due_at, summary },
      }) : null,
      pending.length ? dispatchToConfiguredChannels({
        grievanceId: g.id, eventTitle: title, departmentName: g.department_name,
        status: g.status, summary, traceId: g.trace_id, langsmithShare: () => store.notificationShare(g),
      }, process.env, pending, async () => {
        await store.syncFromSharedDbIfStale(0, true);
        const current = await currentCaseForDelivery(store, g.id);
        return !!current && eligible(store, message, current) && pending.every(key => {
          const expected = plan.destination_fingerprints?.[key];
          return !expected || expected === channelDestinationFingerprint(key);
        });
      }).catch((): ChannelDeliveryReceipt[] => pending.map(channel => ({
        ...withheldReceipt(channel, 'Delivery could not be verified. Retrying.'), http_status: null,
      }))) : [] as ChannelDeliveryReceipt[],
    ]);
    if (external) {
      webhook = external;
      webhookSent = true;
      retry = retryable(external);
    }
    const citizenReceipt = receipts.get('telegram');
    if (plan.citizen_telegram && (!citizenReceipt || retryable(citizenReceipt))) {
      const { notifyTelegramCitizenUpdate } = await import('../integrations/telegramBot.ts');
      await store.syncFromSharedDbIfStale(0, true);
      const current = await currentCaseForDelivery(store, g.id);
      if (!current) throw new Error('Committed alert case unavailable');
      const expected = plan.citizen_telegram_fingerprint ?? citizenSessionFingerprint(g.citizen_session_id);
      if (!expected || expected !== citizenSessionFingerprint(current.citizen_session_id)) {
        receipts.set('telegram', withheldReceipt(
          'telegram', 'The ticket holder changed while this citizen notice was pending.', 'citizen',
        ));
      } else if (eligible(store, message, current)) {
        const receipt = await notifyTelegramCitizenUpdate(store, current, typeof data.message === 'string' ? data.message : title);
        if (receipt) channels.push({ ...receipt, audience: 'citizen' });
      } else {
        receipts.set('telegram', withheldReceipt('telegram', 'Case or desk changed before delivery.', 'citizen'));
      }
    }
    for (const r of channels) receipts.set(r.channel, r);
    retry ||= channels.some(retryable);
  }

  const attempts = plan.attempts + 1;
  retry &&= attempts < maxAttempts;
  const results: ChannelDeliveryReceipt[] = [...receipts.values()];
  // PostgreSQL rejects older writes, even when the case clock was ahead.
  const priorTime = Date.parse(message.updated_at ?? message.created_at) || 0;
  const updated: OutboxMessage = {
    ...message, updated_at: new Date(Math.max(Date.now(), priorTime + 1)).toISOString(),
    channel_receipts: results, external_webhook_receipt: webhook,
    delivery_status: receiptStatus(webhook ? [webhook, ...results] : results),
    auto_delivery: retry ? { ...plan, attempts, next_attempt_at: new Date(Date.now() + retryDelay(attempts)).toISOString() } : undefined,
  };
  try {
    await persistence.runInTransactionAsync(() => {
      persistence.persistOutboxMessage(updated);
      if (webhookSent && store.webhookBridge === bridge) {
        store.setWebhookBridge(deliveryConfig);
      }
    });
  } catch {
    // Retry just the receipts, independently of optional bridge diagnostics.
    try {
      await persistence.runInTransactionAsync(() => persistence.persistOutboxMessage(updated));
    } catch {
      store.publishOutboxResult(updated);
      throw new Error('Delivery receipts could not be persisted.');
    }
  }
  store.publishOutboxResult(updated);
  return updated;
}

export async function deliverOutboxMessage(store: NyayaFlowStore, message: OutboxMessage): Promise<boolean> {
  return !!(await attemptDelivery(store, message))?.auto_delivery;
}

export function outboxJob(store: NyayaFlowStore) {
  return async (job: Record<string, unknown>) => {
    if (typeof job.message_id !== 'string') return;
    const message = await persistence.fetchRecordById<OutboxMessage>(job.message_id);
    if (!message || message.message_id !== job.message_id) throw new Error('Committed outbox entry unavailable');
    const due = message.auto_delivery?.next_attempt_at;
    if (due && Date.parse(due) > Date.now()) {
      throw new RetryJobAt('Delivery is not due yet.', due, { deferred: true });
    }
    const next = (await attemptDelivery(store, message))?.auto_delivery;
    if (next) throw new RetryJobAt('External delivery failed; retry outstanding destinations', next.next_attempt_at);
  };
}

let draining = false;
export async function drainSharedOutbox(store: NyayaFlowStore) {
  if (draining || !persistence.postgresPoolEnabled || persistence.deliverySuppressed) return;
  draining = true;
  try {
    for (;;) {
      const messages = await pgRepository.claimOutboxDeliveries(4);
      if (!messages.length) break;
      const results = await Promise.allSettled(messages.map(m => deliverOutboxMessage(store, m)));
      if (results.some(r => r.status === 'rejected')) {
        console.warn('[Outbox] Unfinished deliveries will resume after their leases expire.');
      }
    }
  } catch {
    console.warn('[Outbox] Shared delivery interrupted. The next sweep will resume outstanding alerts.');
  } finally {
    draining = false;
  }
}

function scheduleLocalDelivery(store: NyayaFlowStore, message: OutboxMessage, failures = 0) {
  const plan = message.auto_delivery;
  if (!plan || persistence.deliverySuppressed) return;
  const delay = failures ? retryDelay(failures) : Date.parse(plan.next_attempt_at) - Date.now();
  const run = async () => {
    try {
      const updated = await attemptDelivery(store, message);
      if (updated?.auto_delivery) scheduleLocalDelivery(store, updated);
    } catch {
      if (failures + 1 < maxAttempts) scheduleLocalDelivery(store, message, failures + 1);
      else console.warn('[Outbox] Delivery could not be completed.');
    }
  };
  if (delay > 0) setTimeout(run, delay).unref();
  else void run();
}

export function queueDelivery(store: NyayaFlowStore, message: OutboxMessage) {
  if (persistence.mode === 'sqlite') {
    // Commit the job atomically with its case. SQLite workers can retry this
    // after a restart, even if the message has left the in-memory index.
    persistence.enqueueJob('outbox_fanout', { message_id: message.message_id }, {
      jobId: `outbox:${message.message_id}`, maxAttempts, nextRunAt: message.auto_delivery?.next_attempt_at,
    });
    return;
  }
  // Some callers publish their case in the continuation of the committing
  // promise. Wait for those continuations and the entire publication batch.
  persistence.afterCommit(() => setImmediate(() => {
    if (persistence.postgresPoolEnabled) void drainSharedOutbox(store);
    else scheduleLocalDelivery(store, message);
  }));
}
