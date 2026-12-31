import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import {
  NyayaFlowTelegramBot,
  formatDraftConfirmationMessage,
  formatSubmittedReceiptMessage,
  formatTrackMessage,
  handleTelegramWebhookUpdate,
  isExtractionLocationMissing,
  parseTelegramTextIntent,
  resolveTelegramBotMode,
  verifyTelegramWebhookSecret,
  type PendingTelegramDraft,
} from './telegramBot.ts';
import { redisEngine } from '../cache/redisEngine.ts';
import { persistence } from '../db/persistence.ts';
import { NyayaFlowStore } from '../db/store.ts';
import { officerUpdateGrievance, runGrievancePipeline } from '../agents/pipeline.ts';
import { filenames, snapshot } from '../workflow/policy.ts';
import { workflow } from '../workflow/cases.ts';
import type { Grievance } from '../../../Other_Files/shared/types.ts';

function loadPolicySnapshot(version: number) {
  const files = Object.fromEntries(
    filenames.map((f) => [f, readFileSync(`Database/fixtures/policy/V${version}/${f}`, 'utf8')])
  );
  return snapshot(version, files);
}

function createHarness(store = new NyayaFlowStore()) {
  const sent: { chatId: number; text: string; replyMarkup?: Record<string, unknown> }[] = [];
  const callbacks: { id: string; text?: string }[] = [];
  const bot = new NyayaFlowTelegramBot(store, '', {
    sendMessage: async (chatId, text, replyMarkup) => {
      sent.push({ chatId, text, replyMarkup });
    },
    answerCallbackQuery: async (callbackQueryId, text) => {
      callbacks.push({ id: callbackQueryId, text });
    },
  });
  return { store, bot, sent, callbacks };
}

function buildPendingDraft(overrides: Partial<PendingTelegramDraft> = {}): PendingTelegramDraft {
  return {
    draftId: 'draft-1',
    policy: 'V1',
    chatId: 1001,
    senderName: 'Test Citizen',
    originalText: 'Streetlight outage near Vazirabad, Nanded',
    extraction: {
      language: 'en',
      normalized_english_query: 'Streetlight outage near Vazirabad, Nanded',
      ai_summary: 'Streetlight outage near Vazirabad, Nanded',
      proposed_category_id: 'C009',
      taluka: 'Nanded',
      locality: 'Vazirabad',
      landmark: null,
      urgency: 'Medium',
      sentiment: 'Frustrated',
      confidence: 0.92,
      missing_fields: [],
      readback_mr: 'वजिराबाद, नांदेड येथील तक्रार तयार आहे.',
      readback_hi: 'वजिराबाद, नांदेड की शिकायत तैयार है।',
      readback_en: 'Streetlight outage in Vazirabad, Nanded is ready.',
      model_used: 'gemini-test-model',
      used_deterministic_fallback: false,
    },
    createdAt: Date.now(),
    ...overrides,
  };
}

function bridgeHarness(t: TestContext) {
  const env = {
    TELEGRAM_CHAT_ID: '716101', NYAYAFLOW_ENABLE_TEST_FANOUT: 'true',
    NYAYAFLOW_ENABLE_LIVE_ALERTS: 'true', NYAYAFLOW_TELEGRAM_MODE: 'polling',
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = value;
  }
  const request = t.mock.method(https, 'request', () => { throw new Error('Unexpected HTTPS request'); });
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected fetch'); });
  t.after(() => {
    assert.equal(request.mock.callCount(), 0);
    assert.equal(fetch.mock.callCount(), 0);
  });
  return { ...createHarness(), chatId: Number(env.TELEGRAM_CHAT_ID) };
}

test('Telegram preview requires explicit opt-in, a private operator chat and live writable delivery', async (t) => {
  const { bot, store, chatId, sent, callbacks } = bridgeHarness(t);
  const mirror = { text: '/start', mirrorToTelegram: true };
  assert.equal(bot.getStatus().can_mirror, true);
  assert.match((await bot.ingestBridgeInput({ text: '/start' })).replies[0].text, /NyayaFlow/);
  await bot.ingestBridgeInput({ ...mirror, mirrorToTelegram: 'true' as unknown as boolean });
  await bot.ingestBridgeInput({ ...mirror, chatId: chatId + 1 });
  await bot.triggerBridgeCallback({ callbackData: 'cancel:any', chatId: chatId + 1, mirrorToTelegram: true });
  for (const invalid of ['', '-12345', '@group', '1e4', '0101', '0', '9007199254740992']) {
    process.env.TELEGRAM_CHAT_ID = invalid;
    assert.equal(bot.getStatus().can_mirror, false, invalid);
    await bot.ingestBridgeInput(mirror);
  }
  process.env.TELEGRAM_CHAT_ID = String(chatId);
  process.env.NYAYAFLOW_ENABLE_LIVE_ALERTS = 'false';
  await bot.ingestBridgeInput(mirror);
  assert.equal(bot.getStatus().can_mirror, false);
  process.env.NYAYAFLOW_ENABLE_LIVE_ALERTS = 'true';
  store.autonomyMode = 'READ_ONLY';
  await bot.ingestBridgeInput(mirror);
  assert.equal(bot.getStatus().can_mirror, false);
  store.autonomyMode = 'GUARDED';
  await persistence.withoutLiveDelivery(() => bot.ingestBridgeInput(mirror));
  await persistence.runInSandbox(() => bot.triggerBridgeCallback({ callbackData: 'cancel:any', mirrorToTelegram: true }));
  assert.equal(sent.length, 0);
  const preview = await bot.ingestBridgeInput({ ...mirror, chatId, text: 'Streetlights are off in our lane.' });
  assert.ok(preview.pending_draft_id);
  assert.ok(preview.replies[0].buttons.length);
  await bot.triggerBridgeCallback({ callbackData: `cancel:${preview.pending_draft_id}`, mirrorToTelegram: true });
  assert.deepEqual(sent.map(s => s.chatId), [chatId, chatId]);
  assert.ok(sent.every(s => !s.replyMarkup && s.text.includes('Preview only')));
  assert.deepEqual(callbacks, []);
});

test('Telegram previews isolate officer drafts and tickets from each other and the real private inbox', async (t) => {
  const { bot, store, chatId, sent, callbacks } = bridgeHarness(t);
  const realDraft = JSON.stringify(buildPendingDraft({ chatId }));
  await redisEngine.setTelegramDraft(chatId, realDraft, 1800);
  t.after(() => redisEngine.deleteTelegramDraft(chatId));
  const published = t.mock.method(redisEngine, 'publishStateMutation', async () => {});
  const first = { previewScope: 'officer-A' };
  const second = { previewScope: 'officer-B' };
  const initial = await bot.ingestBridgeInput({ ...first, text: 'YES' });
  assert.match(initial.replies[0].text, /No pending/);
  const draft = await bot.ingestBridgeInput({ ...first, text: 'Main water pipe leaking in Nanded.' });
  assert.ok(draft.pending_draft_id);
  const callbackData = `confirm:${draft.pending_draft_id}`;
  const other = await bot.triggerBridgeCallback({ ...second, callbackData });
  assert.match(other.replies[0].text, /No pending/);
  const submitted = await bot.triggerBridgeCallback({ ...first, callbackData });
  assert.match(submitted.replies[0].text, /Grievance Registered/);
  assert.match((await bot.ingestBridgeInput({ ...second, text: '/mytickets' })).replies[0].text, /no filed/i);
  assert.equal(sent.length, 0);
  assert.equal(callbacks.length, 0);
  assert.equal(await redisEngine.getTelegramDraft(chatId), realDraft);
  assert.equal(published.mock.callCount(), 0);
  assert.equal(store.grievances.size, 0);
  assert.equal(store.auditLogs.length, 0);
  assert.equal(store.outbox.length, 0);
  assert.equal(bot.getStatus().messages_handled, 0);
  const [mine] = await Promise.all([
    bot.ingestBridgeInput({ ...first, text: '/mytickets' }),
    bot.handleUpdate({ update_id: 1, callback_query: {
      id: 'real-callback', from: { id: chatId }, message: { message_id: 1, chat: { id: chatId, type: 'private' } },
      data: 'cancel:draft-1',
    } }),
  ]);
  assert.match(mine.replies[0].text, /Your Filed Grievances/);
  assert.equal(mine.replies.length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Draft cancelled/);
  assert.deepEqual(callbacks.map(c => c.id), ['real-callback']);
});

test('Telegram preview never acknowledges synthetic callbacks over HTTPS, even with a configured token', async (t) => {
  const { store, chatId } = bridgeHarness(t);
  const bot = new NyayaFlowTelegramBot(store, '123456789:FAKE_TOKEN_FOR_TESTING');
  const id = 'GRV-2026-7788';
  store.upsertGrievance({ id, citizen_session_id: `TG-${chatId}`, case_version: 2, ai_summary: 'Private report' } as Grievance);
  const preview = await bot.triggerBridgeCallback({ callbackData: `track:${id}`, chatId });
  assert.match(preview.replies[0].text, /not found/);
  assert.doesNotMatch(preview.replies[0].text, /Private report/);
  const queued = bot.ingestBridgeInput({ text: '/start', mirrorToTelegram: true });
  store.autonomyMode = 'READ_ONLY';
  await queued;
  assert.equal((await bot.pullUpdatesNow()).ok, false);
});

test('parseTelegramTextIntent routes /start, /track, bare GRV IDs, /dispute, /confirm, /answer, confirm/cancel, and Marathi/English complaints', () => {
  assert.deepEqual(parseTelegramTextIntent('/start'), { type: 'START' });
  assert.deepEqual(parseTelegramTextIntent('/help'), { type: 'START' });
  assert.deepEqual(parseTelegramTextIntent('होय'), { type: 'CONFIRM' });
  assert.deepEqual(parseTelegramTextIntent('YES'), { type: 'CONFIRM' });
  assert.deepEqual(parseTelegramTextIntent('रद्द'), { type: 'CANCEL' });
  assert.deepEqual(parseTelegramTextIntent('/track grv-2026-1001'), {
    type: 'TRACK',
    grievanceId: 'GRV-2026-1001',
  });
  assert.deepEqual(parseTelegramTextIntent('GRV-2026-1003'), {
    type: 'TRACK',
    grievanceId: 'GRV-2026-1003',
  });
  assert.deepEqual(parseTelegramTextIntent('/confirm grv-2026-1001 v12'), {
    type: 'CONFIRM_REPAIR',
    grievanceId: 'GRV-2026-1001',
    version: 12,
  });
  assert.deepEqual(parseTelegramTextIntent('/confirm-resolution GRV-2026-1002 v5'), {
    type: 'CONFIRM_REPAIR',
    grievanceId: 'GRV-2026-1002',
    version: 5,
  });
  assert.deepEqual(parseTelegramTextIntent('/answer GRV-2026-1001 landmark=Bus Stand'), {
    type: 'ANSWER',
    grievanceId: 'GRV-2026-1001',
    rawAnswers: 'landmark=Bus Stand',
  });
  assert.deepEqual(parseTelegramTextIntent('/dispute GRV-2026-1001 v13 streetlight still off'), {
    type: 'DISPUTE',
    grievanceId: 'GRV-2026-1001',
    version: 13,
    reason: 'streetlight still off',
  });
  const complaint = parseTelegramTextIntent('नांदेड वजिराबाद मध्ये स्ट्रीट लाईट बंद आहेत');
  assert.equal(complaint.type, 'COMPLAINT');
});

test('Telegram repair commands require a complete version token and a reason only for disputes', () => {
  const id = 'GRV-2026-1001';
  const review = { type: 'REVIEW_REPAIR', grievanceId: id };
  for (const token of ['', '7', 'v', 'v0', 'v07', 'v-7', 'v+7', 'v7.0', 'v7e0', 'v0x7', 'v7x', 'v9007199254740992']) {
    assert.deepEqual(parseTelegramTextIntent(`/confirm ${id} ${token}`), review, token);
    assert.deepEqual(parseTelegramTextIntent(`/dispute ${id} ${token} still broken`), review, token);
  }
  assert.deepEqual(parseTelegramTextIntent(`/confirm-resolution ${id}`), review);
  assert.deepEqual(parseTelegramTextIntent(`/confirm ${id} v7 extra`), review);
  assert.deepEqual(parseTelegramTextIntent(`/dispute ${id} v7   `), review);
  assert.deepEqual(parseTelegramTextIntent('/confirm'), { type: 'START' });
  assert.deepEqual(parseTelegramTextIntent('/dispute invalid v7 broken'), { type: 'START' });
});

test('formatDraftConfirmationMessage, formatSubmittedReceiptMessage, and formatTrackMessage protect identity_hiding cases and redact PII', () => {
  const draftMsg = formatDraftConfirmationMessage(
    {
      language: 'mr',
      normalized_english_query: 'Streetlight outage in Vazirabad Nanded',
      ai_summary: 'Streetlight outage in Vazirabad',
      proposed_category_id: 'C009',
      taluka: 'Nanded',
      locality: 'Vazirabad',
      landmark: null,
      urgency: 'Medium',
      sentiment: 'Frustrated',
      confidence: 0.91,
      missing_fields: [],
      readback_mr: 'वजिराबाद, नांदेड येथील स्ट्रीट लाईटची तक्रार तयार आहे.',
      readback_hi: 'वजिराबाद, नांदेड की स्ट्रीट लाइट शिकायत तैयार है।',
      readback_en: 'Streetlight complaint in Vazirabad, Nanded is ready.',
    },
    'Street Lighting / Streetlight not working'
  );
  assert.ok(draftMsg.includes('वजिराबाद'));
  assert.ok(draftMsg.includes('91%'));

  const sensitiveGrievance = {
    id: 'GRV-2026-1099',
    department_name: 'Public Health Department',
    taluka: 'Kinwat',
    locality: 'Kinwat Town',
    status: 'PENDING_HUMAN_REVIEW',
    priority_band: 'P1',
    priority_score: 2.68,
    policy_decision: 'MANUAL_ONLY',
    policy_rule_id: 'RULE_SENSITIVE_NEVER_AUTOCLOSE',
    sensitive: true,
    identity_hiding: true,
    ai_summary: 'Sunita Deshmukh phone 9890112233 confidential complaint',
    incident_id: null,
    trace_id: 'TRC-sensitive99',
  } as Grievance;

  const receipt = formatSubmittedReceiptMessage(sensitiveGrievance);
  assert.ok(receipt.includes('GRV-2026-1099'));
  assert.ok(receipt.includes('never auto-closed'));
  assert.ok(receipt.includes('An officer is reviewing this'));
  assert.ok(receipt.includes('RULE_SENSITIVE_NEVER_AUTOCLOSE'));
  assert.ok(receipt.includes('/traces/TRC-sensitive99'));

  const tracked = formatTrackMessage(sensitiveGrievance);
  assert.ok(!tracked.includes('Sunita Deshmukh'));
  assert.ok(!tracked.includes('9890112233'));
  assert.ok(tracked.includes('Identity-protected grievance'));
  assert.ok(tracked.includes('An officer is reviewing this'));
});

test('Telegram safety parity: missing location prompt, danger 112 notice, fallback flag, and simulated auto-close label', () => {
  const missingLocExtraction = {
    language: 'en' as const,
    normalized_english_query: 'Fallen electric wire on road',
    ai_summary: 'Fallen electric wire',
    proposed_category_id: 'C001',
    taluka: 'Unspecified',
    locality: 'Unspecified',
    landmark: null,
    urgency: 'Immediate' as const,
    sentiment: 'Distressed' as const,
    confidence: 0.7,
    missing_fields: ['taluka_or_locality'],
    readback_mr: 'वीज तार पडल्याची तक्रार तयार आहे.',
    readback_hi: 'बिजली का तार गिरा होने की शिकायत तैयार है।',
    readback_en: 'Complaint about fallen electric wire is ready.',
    model_used: 'deterministic-local-fallback',
    used_deterministic_fallback: true,
  };

  assert.equal(isExtractionLocationMissing(missingLocExtraction), true);
  const draft = formatDraftConfirmationMessage(missingLocExtraction, 'Road Maintenance');
  assert.ok(draft.includes('Location: Missing'));
  assert.ok(!draft.includes('Nanded'));
  assert.ok(!draft.includes('Vazirabad'));
  assert.ok(draft.includes('Human Officer Review'));

  const dangerGrievance = {
    id: 'GRV-2026-1102',
    department_name: 'Electrical / Safety',
    taluka: 'Unspecified',
    locality: 'Unspecified',
    status: 'PENDING_HUMAN_REVIEW',
    priority_band: 'P1',
    priority_score: 3.1,
    policy_decision: 'MANUAL_ONLY',
    policy_rule_id: 'RULE_DECIDER_DANGER_HUMAN_REVIEW',
    escalation_rule_id: 'RULE_HAZARD_TRIPWIRE_HUMAN_REVIEW',
    is_danger_case: true,
    sensitive: true,
    identity_hiding: false,
    ai_summary: 'Live electric wire fallen near school gate',
    incident_id: null,
    trace_id: 'TRC-danger01',
  } as Grievance;

  const dangerReceipt = formatSubmittedReceiptMessage(dangerGrievance);
  assert.ok(dangerReceipt.includes('112'));
  assert.ok(dangerReceipt.includes('An officer is reviewing this'));
  assert.ok(dangerReceipt.includes('RULE_HAZARD_TRIPWIRE_HUMAN_REVIEW'));
  assert.ok(dangerReceipt.includes('Location: Withheld'));
  assert.ok(formatSubmittedReceiptMessage({ ...dangerGrievance, locality: 'Private lane' }).includes('Location: Withheld'));
  assert.ok(!formatSubmittedReceiptMessage({ ...dangerGrievance, locality: 'Private lane' }).includes('Private lane'));
  assert.ok(formatSubmittedReceiptMessage({ ...dangerGrievance, sensitive: false, is_danger_case: false }).includes('Missing (not specified yet)'));

  const dangerTrack = formatTrackMessage(dangerGrievance);
  assert.ok(!dangerTrack.includes(dangerGrievance.ai_summary));
  assert.ok(dangerTrack.includes('112'));
  assert.ok(dangerTrack.includes('An officer is reviewing this'));

  const simClosed = {
    id: 'GRV-2026-1103',
    department_name: 'Sanitation',
    taluka: 'Nanded',
    locality: 'Taroda',
    status: 'RESOLVED',
    priority_band: 'P3',
    priority_score: 0.9,
    policy_decision: 'ALLOW',
    policy_rule_id: 'RULE_STANDARD_AUTO_CLOSE',
    ai_auto_closed: true,
    sensitive: false,
    identity_hiding: false,
    ai_summary: 'Garbage cleared at Taroda corner',
    incident_id: null,
    trace_id: 'TRC-sim01',
  } as Grievance;

  assert.ok(formatSubmittedReceiptMessage(simClosed).includes('SIMULATED_COMPLETED_DEMO'));
  assert.ok(formatTrackMessage(simClosed).includes('SIMULATED_COMPLETED_DEMO'));
});

test('verifyTelegramWebhookSecret, resolveTelegramBotMode, and Redis/fallback draft persistence work reliably', async () => {
  assert.equal(verifyTelegramWebhookSecret('my-secret-token', 'my-secret-token'), true);
  assert.equal(verifyTelegramWebhookSecret('wrong-secret-token', 'my-secret-token'), false);
  assert.equal(verifyTelegramWebhookSecret('', 'my-secret-token'), false);
  assert.equal(verifyTelegramWebhookSecret('my-secret-token', ''), false);

  const sampleToken = '123456789:ABCDEF_sample_token_value';
  assert.equal(resolveTelegramBotMode({ TELEGRAM_BOT_TOKEN: '' }), 'disabled');
  assert.equal(resolveTelegramBotMode({ TELEGRAM_BOT_TOKEN: sampleToken }), 'polling');
  assert.equal(
    resolveTelegramBotMode({
      TELEGRAM_BOT_TOKEN: sampleToken,
      TELEGRAM_WEBHOOK_SECRET: 'secret123',
    }),
    'webhook'
  );
  assert.equal(
    resolveTelegramBotMode({
      TELEGRAM_BOT_TOKEN: sampleToken,
      NYAYAFLOW_TELEGRAM_MODE: 'disabled',
    }),
    'disabled'
  );

  await redisEngine.setTelegramDraft(778899, JSON.stringify({ test: true }), 120);
  const loaded = await redisEngine.getTelegramDraft(778899);
  assert.equal(loaded, JSON.stringify({ test: true }));
  await redisEngine.deleteTelegramDraft(778899);
  assert.equal(await redisEngine.getTelegramDraft(778899), null);
});

test('Private chat ownership: ignores group/supergroup/mismatched chat IDs and rejects cross-user owner actions', async () => {
  const { store, bot, sent, callbacks } = createHarness();
  const ownerChat = 10101;
  const attackerChat = 20202;

  const owned = await runGrievancePipeline(store, {
    citizen_session_id: `TG-${ownerChat}`,
    citizen_name: 'Owner Citizen',
    citizen_contact: `telegram:${ownerChat}`,
    original_text: 'Streetlight outage in Vazirabad, Nanded',
    normalized_english_query: 'Streetlight outage in Vazirabad, Nanded',
    language: 'en',
    category_id: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'Medium',
    sentiment: 'Frustrated',
    confidence: 0.9,
  });
  owned.status = 'IN_PROGRESS';
  workflow(owned).confirmation = true;
  workflow(owned).missing = ['landmark'];
  store.upsertGrievance(owned);

  // 1. Group / supergroup / channel messages & callbacks must be completely ignored
  await bot.handleUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      from: { id: ownerChat },
      chat: { id: -999888, type: 'group' },
      text: `/track ${owned.id}`,
    },
  });
  await bot.handleUpdate({
    update_id: 2,
    message: {
      message_id: 2,
      from: { id: ownerChat },
      chat: { id: ownerChat, type: 'supergroup' },
      text: `/dispute ${owned.id} broken`,
    },
  });
  await bot.handleUpdate({
    update_id: 3,
    callback_query: {
      id: 'cq-group',
      from: { id: ownerChat },
      message: {
        message_id: 3,
        chat: { id: -999888, type: 'group' },
      },
      data: `confirm_repair:${owned.id}`,
    },
  });

  // 2. Private chat with mismatched from.id !== chat.id or non-positive chat.id must be ignored
  await bot.handleUpdate({
    update_id: 4,
    message: {
      message_id: 4,
      from: { id: attackerChat },
      chat: { id: ownerChat, type: 'private' },
      text: `/confirm ${owned.id}`,
    },
  });
  await bot.handleUpdate({
    update_id: 5,
    callback_query: {
      id: 'cq-mismatch',
      from: { id: attackerChat },
      message: {
        message_id: 5,
        chat: { id: ownerChat, type: 'private' },
      },
      data: `dispute:${owned.id}`,
    },
  });
  await bot.handleUpdate({
    update_id: 6,
    message: {
      message_id: 6,
      from: { id: 0 },
      chat: { id: 0, type: 'private' },
      text: '/start',
    },
  });

  assert.equal(sent.length, 0);
  assert.equal(callbacks.length, 0);
  assert.equal(bot.getStatus().messages_handled, 0);
  assert.equal(store.grievances.get(owned.id)!.status, 'IN_PROGRESS');

  // 3. Another valid private user (attackerChat) cannot track, dispute, answer, or confirm owner's ticket
  await bot.handleUpdate({
    update_id: 7,
    message: {
      message_id: 7,
      from: { id: attackerChat },
      chat: { id: attackerChat, type: 'private' },
      text: `/track ${owned.id}`,
    },
  });
  await bot.handleUpdate({
    update_id: 8,
    message: {
      message_id: 8,
      from: { id: attackerChat },
      chat: { id: attackerChat, type: 'private' },
      text: `/dispute ${owned.id} hijack`,
    },
  });
  await bot.handleUpdate({
    update_id: 9,
    message: {
      message_id: 9,
      from: { id: attackerChat },
      chat: { id: attackerChat, type: 'private' },
      text: `/answer ${owned.id} landmark=Spoofed`,
    },
  });
  await bot.handleUpdate({
    update_id: 10,
    message: {
      message_id: 10,
      from: { id: attackerChat },
      chat: { id: attackerChat, type: 'private' },
      text: `/confirm ${owned.id}`,
    },
  });
  await bot.handleUpdate({
    update_id: 11,
    callback_query: {
      id: 'cq-other-confirm',
      from: { id: attackerChat },
      message: { message_id: 11, chat: { id: attackerChat, type: 'private' } },
      data: `confirm_repair:${owned.id}`,
    },
  });
  await bot.handleUpdate({
    update_id: 12,
    callback_query: {
      id: 'cq-other-followup',
      from: { id: attackerChat },
      message: { message_id: 12, chat: { id: attackerChat, type: 'private' } },
      data: `followup:${owned.id}`,
    },
  });
  await bot.handleUpdate({
    update_id: 13,
    callback_query: {
      id: 'cq-other-ans',
      from: { id: attackerChat },
      message: { message_id: 13, chat: { id: attackerChat, type: 'private' } },
      data: `ans:${owned.id}:landmark:Spoofed`,
    },
  });

  for (const msg of sent) {
    assert.equal(msg.chatId, attackerChat);
    assert.ok(msg.text.includes('was not found'));
    assert.ok(!msg.text.includes('Vazirabad'));
  }
  const current = store.grievances.get(owned.id)!;
  assert.equal(current.status, 'IN_PROGRESS');
  assert.equal(current.workflow?.confirmation, true);
  assert.deepEqual(current.workflow?.missing, ['landmark']);
});

test('Draft lifecycle: stale confirmation/cancellation, confirmation expiry, and repeated/concurrent submissions', async () => {
  const { store, bot, sent, callbacks } = createHarness();
  const chatId = 30303;
  await redisEngine.deleteTelegramDraft(chatId);

  // 1. Expired draft (>30m old) is rejected on both confirm callback and text YES
  const expiredDraft = buildPendingDraft({
    draftId: 'draft-expired',
    chatId,
    createdAt: Date.now() - 31 * 60 * 1000,
    expiresAt: Date.now() - 60 * 1000,
  });
  await redisEngine.setTelegramDraft(chatId, JSON.stringify(expiredDraft), 120);

  await bot.handleUpdate({
    update_id: 101,
    callback_query: {
      id: 'cq-exp',
      from: { id: chatId },
      message: { message_id: 101, chat: { id: chatId, type: 'private' } },
      data: 'confirm:draft-expired',
    },
  });
  assert.equal(store.grievances.size, 0);
  assert.equal(bot.getStatus().tickets_created, 0);
  assert.ok(sent.at(-1)!.text.includes('expired'));
  assert.ok(callbacks.at(-1)!.text?.includes('expired'));
  assert.equal(await redisEngine.getTelegramDraft(chatId), null);

  await bot.handleUpdate({
    update_id: 102,
    message: {
      message_id: 102,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: 'YES',
    },
  });
  assert.equal(store.grievances.size, 0);
  assert.ok(sent.at(-1)!.text.includes('No pending grievance draft'));

  // 2b. Cancel active draft via cancel:<id>, then re-tapping confirm:<id> is rejected
  const cancelableDraft = buildPendingDraft({
    draftId: 'draft-to-cancel',
    chatId,
    originalText: 'Streetlight issue in Cidco, Nanded',
  });
  await redisEngine.setTelegramDraft(chatId, JSON.stringify(cancelableDraft), 1800);
  await bot.handleUpdate({
    update_id: 1020,
    callback_query: {
      id: 'cq-cancel-active',
      from: { id: chatId },
      message: { message_id: 1020, chat: { id: chatId, type: 'private' } },
      data: 'cancel:draft-to-cancel',
    },
  });
  assert.equal(await redisEngine.getTelegramDraft(chatId), null);
  assert.ok(sent.at(-1)!.text.includes('Draft cancelled'));

  await bot.handleUpdate({
    update_id: 1021,
    callback_query: {
      id: 'cq-confirm-after-cancel',
      from: { id: chatId },
      message: { message_id: 1021, chat: { id: chatId, type: 'private' } },
      data: 'confirm:draft-to-cancel',
    },
  });
  assert.equal(store.grievances.size, 0);
  assert.ok(sent.at(-1)!.text.includes('No pending grievance draft'));

  // 2. Stale confirm/cancel from an older draft does NOT affect a newer active draft
  const newerDraft = buildPendingDraft({
    draftId: 'draft-new',
    chatId,
    originalText: 'Newer water leakage report in Taroda, Nanded',
  });
  await redisEngine.setTelegramDraft(chatId, JSON.stringify(newerDraft), 1800);

  await bot.handleUpdate({
    update_id: 103,
    callback_query: {
      id: 'cq-stale-confirm',
      from: { id: chatId },
      message: { message_id: 103, chat: { id: chatId, type: 'private' } },
      data: 'confirm:draft-old',
    },
  });
  assert.equal(store.grievances.size, 0);
  assert.ok(sent.at(-1)!.text.includes('replaced by a newer draft'));
  assert.ok(callbacks.at(-1)!.text?.includes('replaced'));
  assert.ok(await redisEngine.getTelegramDraft(chatId), 'Newer draft must remain active');

  await bot.handleUpdate({
    update_id: 104,
    callback_query: {
      id: 'cq-stale-cancel',
      from: { id: chatId },
      message: { message_id: 104, chat: { id: chatId, type: 'private' } },
      data: 'cancel:draft-old',
    },
  });
  assert.ok(sent.at(-1)!.text.includes('replaced by a newer draft'));
  assert.ok(callbacks.at(-1)!.text?.includes('no longer active'));
  assert.ok(await redisEngine.getTelegramDraft(chatId), 'Stale cancel must not delete newer draft');

  // 3. Concurrent double-tap on confirm:draft-new creates ONLY ONE ticket
  await Promise.all([
    bot.handleUpdate({
      update_id: 105,
      callback_query: {
        id: 'cq-double-1',
        from: { id: chatId },
        message: { message_id: 105, chat: { id: chatId, type: 'private' } },
        data: 'confirm:draft-new',
      },
    }),
    bot.handleUpdate({
      update_id: 106,
      callback_query: {
        id: 'cq-double-2',
        from: { id: chatId },
        message: { message_id: 106, chat: { id: chatId, type: 'private' } },
        data: 'confirm:draft-new',
      },
    }),
  ]);
  assert.equal(store.grievances.size, 1);
  assert.equal(bot.getStatus().tickets_created, 1);
  assert.equal(await redisEngine.getTelegramDraft(chatId), null);

  // 4. Sequential replay (e.g. if draft persisted/re-saved with same draftId) is idempotent
  await redisEngine.setTelegramDraft(chatId, JSON.stringify(newerDraft), 1800);
  await bot.handleUpdate({
    update_id: 107,
    callback_query: {
      id: 'cq-replay',
      from: { id: chatId },
      message: { message_id: 107, chat: { id: chatId, type: 'private' } },
      data: 'confirm:draft-new',
    },
  });
  assert.equal(store.grievances.size, 1);
  assert.equal(bot.getStatus().tickets_created, 1);
  assert.ok(sent.at(-1)!.text.includes('already registered'));
  assert.equal(await redisEngine.getTelegramDraft(chatId), null);

  // 5. Webhook update_id deduplication
  const webhookChat = 40404;
  const dupUpdate = {
    update_id: 99112233,
    message: {
      message_id: 1,
      from: { id: webhookChat },
      chat: { id: webhookChat, type: 'private' },
      text: '/start',
    },
  };
  const first = await handleTelegramWebhookUpdate(store, dupUpdate);
  const second = await handleTelegramWebhookUpdate(store, dupUpdate);
  assert.equal(first.deduplicated, undefined);
  assert.equal(second.deduplicated, true);
});

function createRepairHarness(t: TestContext) {
  t.mock.method(NyayaFlowStore.prototype, 'seedFromDisk', () => {});
  const published = t.mock.method(redisEngine, 'publishStateMutation', async () => {});
  const harness = createHarness();
  const chatId = 80808;
  const g = {
    id: 'GRV-2026-8080',
    citizen_session_id: `TG-${chatId}`,
    category_id: 'C009',
    department_id: 'D005',
    department_name: 'Electricity Distribution',
    taluka: 'Nanded',
    ai_summary: 'Streetlight outage near the market',
    priority_band: 'P3',
    priority_score: 1,
    priority_breakdown: { reasons: [] as string[] },
    status: 'IN_PROGRESS',
    case_version: 7,
    policy_decision: 'ALLOW',
    policy_rule_id: 'RULE_TEST',
    resolution_notes: 'Internal assignment details',
    trace_id: 'TRC-repair',
    due_at: '2026-12-31T00:00:00Z',
    sensitive: false,
    identity_hiding: false,
  } as Grievance;
  workflow(g).confirmation = true;
  workflow(g).note = 'Replacement lamp fitted. Contact 9890112233.';
  harness.store.upsertGrievance(g);

  let sequence = 0;
  function deliver(input: string, sender = chatId) {
    const update_id = ++sequence;
    const from = { id: sender };
    const message = { message_id: update_id, chat: { id: sender, type: 'private' } };
    return harness.bot.handleUpdate(input.startsWith('/')
      ? { update_id, message: { ...message, from, text: input } }
      : { update_id, callback_query: { id: `cq-${update_id}`, from, message, data: input } });
  }
  function buttons() {
    const rows = harness.sent.at(-1)?.replyMarkup?.inline_keyboard as { callback_data: string }[][] | undefined;
    return rows?.flat().map((button) => button.callback_data) ?? [];
  }
  return { ...harness, g, deliver, buttons, published };
}

for (const channel of ['text', 'callback']) {
  test(`Telegram ${channel}: missing, malformed and stale decisions only refresh; current versions confirm and reopen`, async (t) => {
    const { g, store, sent, callbacks, deliver, buttons, published } = createRepairHarness(t);
    const tx = t.mock.method(persistence, 'runInTransactionAsync');
    const before = structuredClone(g);
    const id = g.id;
    const confirm = channel === 'text' ? `/confirm ${id} v7` : `confirm_repair:${id}:7`;
    const dispute = (version: number) => channel === 'text'
      ? `/dispute ${id} v${version} Lamp still flickers`
      : `dispute:${id}:${version}`;
    const invalid = channel === 'text'
      ? [
          `/confirm ${id}`, `/confirm ${id} v6`, `/confirm ${id} v7.0`, `/confirm ${id} v7 extra`,
          `/confirm-resolution ${id} 7`, `/dispute ${id}`, `/dispute ${id} Lamp still flickers`,
          dispute(6), `/dispute ${id} v7`, `/dispute ${id} v+7 broken`, `/dispute ${id} v7foo broken`,
        ]
      : ['confirm_repair', 'dispute'].flatMap((action) =>
          ['', ':', ':6', ':v7', ':7e0', ':07', ':7:', ':7:extra'].map((suffix) => `${action}:${id}${suffix}`)
        );
    for (const input of invalid) {
      const count = sent.length;
      await deliver(input);
      assert.equal(sent.length, count + 1, input);
      const { text } = sent.at(-1)!;
      assert.match(text, /No action was taken.*review/i, input);
      assert.match(text, /Status: IN_PROGRESS · v7/);
      assert.match(text, /Completion note: Replacement lamp fitted\. Contact \[REDACTED_PHONE\]/);
      assert.doesNotMatch(text, /9890112233|Internal assignment/);
      assert.ok(text.includes(`/confirm ${id} v7`));
      assert.ok(text.includes(`/dispute ${id} v7 `));
      assert.deepEqual(buttons(), [`confirm_repair:${id}:7`, `dispute:${id}:7`, `track:${id}`]);
      assert.deepEqual(store.grievances.get(id), before, input);
    }
    assert.equal(callbacks.length, channel === 'callback' ? invalid.length : 0);
    assert.equal(tx.mock.callCount(), 0);
    assert.equal(published.mock.callCount(), 0);
    assert.equal(store.auditLogs.length, 0);
    assert.equal(store.outbox.length, 0);

    await deliver(confirm);
    const resolved = store.grievances.get(id)!;
    assert.equal(resolved.status, 'RESOLVED');
    assert.equal(resolved.case_version, 8);
    assert.ok(sent.at(-1)!.text.includes(`/dispute ${id} v8 `));
    assert.deepEqual(buttons(), [`dispute:${id}:8`, `track:${id}`]);
    await deliver(dispute(7));
    assert.match(sent.at(-1)!.text, /Status: RESOLVED · v8/);
    assert.deepEqual(buttons(), [`dispute:${id}:8`, `track:${id}`]);
    assert.equal(store.grievances.get(id), resolved);
    await deliver(dispute(8));
    const reopened = store.grievances.get(id)!;
    assert.equal(reopened.status, 'REOPENED_DISPUTE');
    assert.equal(reopened.case_version, 9);
    if (channel === 'text') assert.equal(reopened.resolution_notes, 'Disputed by citizen: Lamp still flickers');
    assert.deepEqual(buttons(), [`track:${id}`]);
    assert.deepEqual(tx.mock.calls.map((c) => c.arguments[1]?.expectedCase), [{ id, version: 7 }, { id, version: 8 }]);
    assert.equal(published.mock.callCount(), 2);
    assert.equal(store.auditLogs.length, 2);
    assert.equal(store.outbox.length, 1);
  });
}

test('Telegram refresh hides protected completion notes and only offers decisions to the owner', async (t) => {
  const { g, store, sent, deliver, buttons, published } = createRepairHarness(t);
  for (const input of [`/confirm ${g.id} v7`, `dispute:${g.id}:7`, `/dispute ${g.id} broken`, `confirm_repair:${g.id}:bad`]) {
    await deliver(input, 80809);
    assert.match(sent.at(-1)!.text, /was not found/);
    assert.doesNotMatch(sent.at(-1)!.text, /lamp|market|Status:|v7/i);
    assert.deepEqual(buttons(), []);
  }
  for (const flag of ['sensitive', 'identity_hiding', 'is_danger_case']) {
    const protectedTicket = { ...g, [flag]: true };
    store.upsertGrievance(protectedTicket);
    await deliver(`confirm_repair:${g.id}`);
    assert.match(sent.at(-1)!.text, /Status: IN_PROGRESS · v7/);
    assert.doesNotMatch(sent.at(-1)!.text, /Completion note|lamp|market|9890112233|Internal assignment/i);
    assert.doesNotMatch(formatSubmittedReceiptMessage(protectedTicket), /lamp|9890112233/i);
    assert.ok(buttons().includes(`confirm_repair:${g.id}:7`));
  }
  assert.equal(published.mock.callCount(), 0);
  assert.equal(store.auditLogs.length, 0);
});

test('Telegram checks the stored version and ownership even when the cached repair matches', async (t) => {
  const { g, store, sent, deliver, buttons, published } = createRepairHarness(t);
  let stored = structuredClone(g);
  stored.case_version++;
  workflow(stored).note = 'New wiring installed.';
  t.mock.getter(persistence, 'mode', () => 'sqlite' as const);
  t.mock.method(persistence, 'fetchRecordById', async (id: string) => id === g.id ? stored : null);
  const tx = t.mock.method(persistence, 'runInTransactionAsync');

  await deliver(`/confirm ${g.id} v7`);
  assert.equal(store.grievances.get(g.id)?.case_version, 8);
  assert.match(sent.at(-1)!.text, /Status: IN_PROGRESS · v8/);
  assert.match(sent.at(-1)!.text, /Completion note: New wiring installed/);
  assert.doesNotMatch(sent.at(-1)!.text, /Replacement lamp/);
  assert.deepEqual(buttons(), [`confirm_repair:${g.id}:8`, `dispute:${g.id}:8`, `track:${g.id}`]);

  stored = { ...stored, case_version: 9, citizen_session_id: 'TG-80809' };
  await deliver(`dispute:${g.id}:8`);
  assert.match(sent.at(-1)!.text, /was not found/);
  assert.doesNotMatch(sent.at(-1)!.text, /Status:|wiring/);
  assert.deepEqual(buttons(), []);
  assert.equal(tx.mock.callCount(), 0);
  assert.equal(published.mock.callCount(), 0);
});

test('Telegram refreshes after a conflicting write without replaying the decision', async (t) => {
  const { g, store, sent, deliver, buttons, published } = createRepairHarness(t);
  const replacement = structuredClone(g);
  replacement.case_version++;
  workflow(replacement).note = 'The entire fitting was replaced.';
  const tx = t.mock.method(persistence, 'runInTransactionAsync', async () => {
    store.upsertGrievance(replacement);
    throw new Error('Concurrent case update; refresh before writing');
  });
  await deliver(`dispute:${g.id}:7`);
  assert.equal(tx.mock.callCount(), 1);
  assert.equal(published.mock.callCount(), 0);
  assert.equal(store.grievances.get(g.id), replacement);
  assert.match(sent.at(-1)!.text, /Completion note: The entire fitting was replaced/);
  assert.deepEqual(buttons(), [`confirm_repair:${g.id}:8`, `dispute:${g.id}:8`, `track:${g.id}`]);
});

test('Concurrent Telegram text and button decisions for one version record just one result', async (t) => {
  const { g, store, deliver, published } = createRepairHarness(t);
  await Promise.all([deliver(`/confirm ${g.id} v7`), deliver(`dispute:${g.id}:7`)]);
  assert.equal(store.grievances.get(g.id)?.case_version, 8);
  assert.equal(store.auditLogs.length, 1);
  assert.equal(published.mock.callCount(), 1);
});

test('Telegram-only reporter lifecycle: missing follow-up answers, repair confirmation, and dispute eligibility', async () => {
  const { store, bot, sent } = createHarness();
  store.installSnapshot(loadPolicySnapshot(3));
  const chatId = 50505;

  // Create draft with category C002 (V3 required_fields: affected_sites [integer 1..500], access_blocked [boolean])
  const draft = buildPendingDraft({
    draftId: 'draft-v3-c002',
    policy: store.snapshot!.digest,
    chatId,
    originalText: 'Broken footpath tiles near Market Road, Nanded',
    extraction: {
      language: 'en',
      normalized_english_query: 'Broken footpath tiles near Market Road, Nanded',
      ai_summary: 'Broken footpath tiles near Market Road, Nanded',
      proposed_category_id: 'C002',
      taluka: 'Nanded',
      locality: 'Market Road',
      landmark: null,
      urgency: 'Medium',
      sentiment: 'Frustrated',
      confidence: 0.91,
      missing_fields: [],
      readback_mr: 'मार्केट रोड तक्रार तयार आहे.',
      readback_hi: 'मार्केट रोड शिकायत तैयार है।',
      readback_en: 'Footpath complaint in Market Road, Nanded is ready.',
      model_used: 'gemini-test-model',
      used_deterministic_fallback: false,
    },
  });
  await redisEngine.setTelegramDraft(chatId, JSON.stringify(draft), 1800);

  await bot.handleUpdate({
    update_id: 201,
    callback_query: {
      id: 'cq-submit-v3',
      from: { id: chatId },
      message: { message_id: 201, chat: { id: chatId, type: 'private' } },
      data: 'confirm:draft-v3-c002',
    },
  });

  assert.equal(store.grievances.size, 1);
  const g = [...store.grievances.values()][0];
  assert.deepEqual(g.workflow?.missing, ['affected_sites', 'access_blocked']);

  // Receipt must prompt for follow-up and MUST NOT offer dispute on an active incomplete ticket
  const receiptMsg = sent.at(-1)!;
  assert.ok(receiptMsg.text.includes('affected_sites'));
  const receiptCbData = JSON.stringify(receiptMsg.replyMarkup ?? {});
  assert.ok(receiptCbData.includes(`followup:${g.id}`));
  assert.ok(!receiptCbData.includes(`dispute:${g.id}`));
  assert.ok(!receiptCbData.includes(`confirm_repair:${g.id}`));

  // 1. Ineligible dispute & premature confirm-resolution must both be rejected
  await bot.handleUpdate({
    update_id: 202,
    message: {
      message_id: 202,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/dispute ${g.id} v${g.case_version} premature`,
    },
  });
  assert.ok(sent.at(-1)!.text.includes('no reported completion to dispute'));
  assert.notEqual(store.grievances.get(g.id)!.status, 'REOPENED_DISPUTE');

  await bot.handleUpdate({
    update_id: 203,
    message: {
      message_id: 203,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/confirm ${g.id} v${g.case_version}`,
    },
  });
  assert.ok(sent.at(-1)!.text.includes('not ready for repair confirmation'));
  assert.notEqual(store.grievances.get(g.id)!.status, 'RESOLVED');

  // 2. Invalid follow-up answer must be rejected cleanly with guidance
  const vBeforeInvalid = store.grievances.get(g.id)!.case_version;
  await bot.handleUpdate({
    update_id: 204,
    message: {
      message_id: 204,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/answer ${g.id} affected_sites=not-a-number`,
    },
  });
  assert.ok(sent.at(-1)!.text.includes('whole number'));
  assert.equal(store.grievances.get(g.id)!.case_version, vBeforeInvalid);
  assert.deepEqual(store.grievances.get(g.id)!.workflow?.missing, ['affected_sites', 'access_blocked']);

  // 3. The officer's reassignment must survive both steps of the guided follow-up.
  const reassigned = officerUpdateGrievance({
    store, grievanceId: g.id, version: g.case_version, officerId: 'Test officer', departmentId: 'D021',
  });
  assert.ok(reassigned);
  assert.notEqual(g.department_id, reassigned.department_id);
  assert.equal(reassigned.workflow?.manualDepartment, 'D021');
  await bot.handleUpdate({
    update_id: 205,
    callback_query: {
      id: 'cq-followup-start',
      from: { id: chatId },
      message: { message_id: 205, chat: { id: chatId, type: 'private' } },
      data: `followup:${g.id}`,
    },
  });
  assert.ok(sent.at(-1)!.text.includes('affected_sites'));

  await bot.handleUpdate({
    update_id: 206,
    message: {
      message_id: 206,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: '4',
    },
  });
  assert.deepEqual(store.grievances.get(g.id)!.workflow?.missing, ['access_blocked']);
  assert.equal(store.grievances.get(g.id)!.workflow?.answers.affected_sites, 4);
  assert.equal(store.grievances.get(g.id)!.department_id, 'D021');
  // Bot automatically prompts next missing boolean field with Yes/No callback buttons
  assert.ok(sent.at(-1)!.text.includes('access_blocked'));
  assert.ok(JSON.stringify(sent.at(-1)!.replyMarkup ?? {}).includes(`ans:${g.id}:access_blocked:true`));

  await bot.handleUpdate({
    update_id: 207,
    callback_query: {
      id: 'cq-followup-bool',
      from: { id: chatId },
      message: { message_id: 207, chat: { id: chatId, type: 'private' } },
      data: `ans:${g.id}:access_blocked:true`,
    },
  });
  const afterAnswers = store.grievances.get(g.id)!;
  assert.equal(afterAnswers.department_id, 'D021');
  assert.equal(afterAnswers.department_name, store.departments.get('D021')!.department_name);
  assert.equal(afterAnswers.workflow?.manualDepartment, 'D021');
  assert.equal(afterAnswers.workflow?.assignment, reassigned.workflow?.assignment);
  assert.match(afterAnswers.workflow!.owner, /^D021 · /);
  assert.equal(store.approvals.get(afterAnswers.workflow!.approvalId!)?.action_payload.department_id, 'D021');
  assert.deepEqual(afterAnswers.workflow?.missing, []);
  assert.equal(afterAnswers.workflow?.answers.access_blocked, true);
  assert.ok(afterAnswers.workflow?.events.some((e) => e.reason === 'Follow-up received'));
  assert.ok(sent.at(-1)!.text.includes('All requested details are complete'));

  // 4. Simulate officer completion awaiting citizen confirmation
  const completed = structuredClone(afterAnswers);
  const wCompleted = workflow(completed);
  wCompleted.approvedAssignment = wCompleted.assignment;
  wCompleted.tasks = [];
  wCompleted.mode = 'officer_note';
  wCompleted.note = 'Footpath tiles replaced and levelled.';
  wCompleted.confirmation = true;
  wCompleted.waitingSince = store.getEffectiveNowIso();
  completed.status = 'IN_PROGRESS';
  completed.case_version += 1;
  store.upsertGrievance(completed);

  // /track must now show both Confirm Repair and Dispute buttons
  await bot.handleUpdate({
    update_id: 208,
    message: {
      message_id: 208,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/track ${g.id}`,
    },
  });
  const trackMarkup = JSON.stringify(sent.at(-1)!.replyMarkup ?? {});
  assert.ok(sent.at(-1)!.text.includes(`Completion note: ${wCompleted.note}`));
  assert.ok(sent.at(-1)!.text.includes(`/confirm ${g.id} v${completed.case_version}`));
  assert.ok(trackMarkup.includes(`confirm_repair:${g.id}:${completed.case_version}`));
  assert.ok(trackMarkup.includes(`dispute:${g.id}:${completed.case_version}`));

  // Stale confirm_repair or dispute button from an older repair version must be rejected cleanly
  await bot.handleUpdate({
    update_id: 2081,
    callback_query: {
      id: 'cq-stale-confirm',
      from: { id: chatId },
      message: { message_id: 2081, chat: { id: chatId, type: 'private' } },
      data: `confirm_repair:${g.id}:${completed.case_version - 1}`,
    },
  });
  assert.equal(store.grievances.get(g.id)!.status, 'IN_PROGRESS');
  assert.ok(sent.at(-1)!.text.includes('ticket has changed'));

  await bot.handleUpdate({
    update_id: 2082,
    callback_query: {
      id: 'cq-stale-dispute',
      from: { id: chatId },
      message: { message_id: 2082, chat: { id: chatId, type: 'private' } },
      data: `dispute:${g.id}:${completed.case_version - 1}`,
    },
  });
  assert.equal(store.grievances.get(g.id)!.status, 'IN_PROGRESS');
  assert.ok(sent.at(-1)!.text.includes('ticket has changed'));

  // Citizen confirms repair via current version-bound Telegram button
  await bot.handleUpdate({
    update_id: 209,
    callback_query: {
      id: 'cq-confirm-repair',
      from: { id: chatId },
      message: { message_id: 209, chat: { id: chatId, type: 'private' } },
      data: `confirm_repair:${g.id}:${completed.case_version}`,
    },
  });
  const resolved = store.grievances.get(g.id)!;
  assert.equal(resolved.status, 'RESOLVED');
  assert.equal(resolved.workflow?.confirmation, false);
  assert.ok(resolved.workflow?.repairedAt);
  assert.ok(store.auditLogs.some((l) => l.grievance_id === g.id && l.rule_id === 'RULE_CITIZEN_CONFIRMED'));

  // Repeating /confirm after RESOLVED is idempotent
  const resolvedVersion = resolved.case_version;
  await bot.handleUpdate({
    update_id: 210,
    message: {
      message_id: 210,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/confirm ${g.id} v${resolvedVersion}`,
    },
  });
  assert.equal(store.grievances.get(g.id)!.case_version, resolvedVersion);
  assert.ok(sent.at(-1)!.text.includes('already confirmed as resolved'));

  // 5. Citizen can dispute a RESOLVED ticket and re-disputing is idempotent
  const preDisputeBand = resolved.priority_band;
  const expectedElevated = preDisputeBand === 'P4' ? 'P3' : preDisputeBand === 'P3' ? 'P2' : 'P1';
  await bot.handleUpdate({
    update_id: 211,
    message: {
      message_id: 211,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/dispute ${g.id} v${resolvedVersion} Tiles cracked again after rain`,
    },
  });
  const disputed = store.grievances.get(g.id)!;
  assert.equal(disputed.status, 'REOPENED_DISPUTE');
  assert.equal(disputed.workflow?.confirmation, false);
  assert.equal(disputed.priority_band, expectedElevated);

  const disputedVersion = disputed.case_version;
  await bot.handleUpdate({
    update_id: 212,
    callback_query: {
      id: 'cq-redispute',
      from: { id: chatId },
      message: { message_id: 212, chat: { id: chatId, type: 'private' } },
      data: `dispute:${g.id}:${disputedVersion}`,
    },
  });
  assert.equal(store.grievances.get(g.id)!.case_version, disputedVersion);
  assert.ok(sent.at(-1)!.text.includes('already reopened under dispute'));
});

test('Telegram /answer multi-field command and dispute while awaiting confirmation work end-to-end', async () => {
  const { store, bot, sent } = createHarness();
  store.installSnapshot(loadPolicySnapshot(3));
  const chatId = 60606;

  // Create ticket under C004 (impact [enum: single|street|area|district], affected_sites [integer: 1..500])
  const g = await runGrievancePipeline(store, {
    citizen_session_id: `TG-${chatId}`,
    citizen_name: 'Telegram Citizen',
    citizen_contact: `telegram:${chatId}`,
    original_text: 'Irregular water supply in Cidco, Nanded',
    normalized_english_query: 'Irregular water supply in Cidco, Nanded',
    language: 'en',
    category_id: 'C004',
    taluka: 'Nanded',
    locality: 'Cidco',
    urgency: 'Medium',
    sentiment: 'Frustrated',
    confidence: 0.9,
  });
  assert.deepEqual(g.workflow?.missing, ['impact', 'affected_sites']);

  await bot.handleUpdate({
    update_id: 301,
    message: {
      message_id: 301,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/answer ${g.id} impact=street, affected_sites=12`,
    },
  });
  const answered = store.grievances.get(g.id)!;
  assert.deepEqual(answered.workflow?.missing, []);
  assert.equal(answered.workflow?.answers.impact, 'street');
  assert.equal(answered.workflow?.answers.affected_sites, 12);

  // Officer reports completion; citizen rejects/disputes instead of confirming
  const awaitingConfirm = structuredClone(answered);
  workflow(awaitingConfirm).confirmation = true;
  workflow(awaitingConfirm).note = 'Valve adjusted.';
  awaitingConfirm.status = 'IN_PROGRESS';
  awaitingConfirm.case_version += 1;
  store.upsertGrievance(awaitingConfirm);

  await bot.handleUpdate({
    update_id: 302,
    callback_query: {
      id: 'cq-dispute-awaiting',
      from: { id: chatId },
      message: { message_id: 302, chat: { id: chatId, type: 'private' } },
      data: `dispute:${g.id}:${awaitingConfirm.case_version}`,
    },
  });

  const reopened = store.grievances.get(g.id)!;
  assert.equal(reopened.status, 'REOPENED_DISPUTE');
  assert.equal(reopened.workflow?.confirmation, false);
  assert.ok(sent.at(-1)!.text.includes('Dispute Recorded & Case Reopened'));

  // Active follow-up prompt can be cancelled without mutating ticket
  const followChat = 70707;
  const gCancel = await runGrievancePipeline(store, {
    citizen_session_id: `TG-${followChat}`,
    citizen_name: 'Followup Cancel Citizen',
    citizen_contact: `telegram:${followChat}`,
    original_text: 'Broken footpath in Cidco, Nanded',
    normalized_english_query: 'Broken footpath in Cidco, Nanded',
    language: 'en',
    category_id: 'C002',
    taluka: 'Nanded',
    locality: 'Cidco',
    urgency: 'Medium',
    sentiment: 'Frustrated',
    confidence: 0.9,
  });
  await bot.handleUpdate({
    update_id: 303,
    callback_query: {
      id: 'cq-followup-open',
      from: { id: followChat },
      message: { message_id: 303, chat: { id: followChat, type: 'private' } },
      data: `followup:${gCancel.id}`,
    },
  });
  await bot.handleUpdate({
    update_id: 304,
    message: {
      message_id: 304,
      from: { id: followChat },
      chat: { id: followChat, type: 'private' },
      text: 'cancel',
    },
  });
  assert.ok(sent.at(-1)!.text.includes('Follow-up prompt cancelled'));
  assert.deepEqual(store.grievances.get(gCancel.id)!.workflow?.missing, ['affected_sites', 'access_blocked']);

  // Cannot confirm repair while blockers exist (e.g. missing follow-up fields) even if confirmation=true
  const blockedConfirm = structuredClone(store.grievances.get(gCancel.id)!);
  workflow(blockedConfirm).confirmation = true;
  blockedConfirm.status = 'IN_PROGRESS';
  store.upsertGrievance(blockedConfirm);
  await bot.handleUpdate({
    update_id: 305,
    message: {
      message_id: 305,
      from: { id: followChat },
      chat: { id: followChat, type: 'private' },
      text: `/confirm ${gCancel.id} v${blockedConfirm.case_version}`,
    },
  });
  assert.ok(sent.at(-1)!.text.includes('not ready for repair confirmation'));
  assert.equal(store.grievances.get(gCancel.id)!.status, 'IN_PROGRESS');
});

test('Telegram bot prompts for missing details, supports interactive draft edits, /mytickets, and same-ticket officer follow-up loop', async () => {
  const { store, bot, sent } = createHarness();
  store.installSnapshot(loadPolicySnapshot(4));
  const chatId = 80808;

  // 1. Send complaint missing location + policy answers -> bot shows missing prompts and edit buttons
  await bot.handleUpdate({
    update_id: 401,
    message: {
      message_id: 401,
      from: { id: chatId, first_name: 'Nikhil' },
      chat: { id: chatId, type: 'private' },
      text: 'Main water pipe leakage near Bus Stand since morning.',
    },
  });

  const previewMsg = sent.at(-1)!;
  assert.ok(previewMsg.text.includes('Missing details before dispatch'));
  const buttons = ((previewMsg.replyMarkup?.inline_keyboard as { text: string; callback_data: string }[][]) ?? [])
    .flat()
    .map((b) => b.callback_data);
  assert.ok(buttons.some((d) => d.startsWith('edit_loc:')));
  assert.ok(buttons.some((d) => d.startsWith('edit_text:')));
  assert.ok(buttons.some((d) => d.startsWith('fill_missing:') || d.startsWith('draft_ans:')));

  // 2. User edits location conversationally without creating a duplicate draft
  const locCallback = buttons.find((d) => d.startsWith('edit_loc:'))!;
  await bot.handleUpdate({
    update_id: 402,
    callback_query: {
      id: 'cq-edit-loc',
      from: { id: chatId },
      message: { message_id: 402, chat: { id: chatId, type: 'private' } },
      data: locCallback,
    },
  });
  assert.ok(sent.at(-1)!.text.includes('Please reply with your locality / area and taluka'));

  await bot.handleUpdate({
    update_id: 403,
    message: {
      message_id: 403,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: 'Kinwat, Ambadi',
    },
  });
  assert.ok(sent.at(-1)!.text.includes('Kinwat'));
  assert.ok(sent.at(-1)!.text.includes('Ambadi'));

  // 3. User fills missing policy details via fill_missing button + direct reply
  const fillCallback = ((sent.at(-1)!.replyMarkup?.inline_keyboard as { callback_data: string }[][]) ?? [])
    .flat()
    .map((b) => b.callback_data)
    .find((d) => d.startsWith('fill_missing:'));
  if (fillCallback) {
    await bot.handleUpdate({
      update_id: 404,
      callback_query: {
        id: 'cq-fill-missing',
        from: { id: chatId },
        message: { message_id: 404, chat: { id: chatId, type: 'private' } },
        data: fillCallback,
      },
    });
    const promptMsg = sent.at(-1)!;
    const quickAns = ((promptMsg.replyMarkup?.inline_keyboard as { callback_data: string }[][]) ?? [])
      .flat()
      .map((b) => b.callback_data)
      .find((d) => d.startsWith('draft_ans:'));
    if (quickAns) {
      await bot.handleUpdate({
        update_id: 405,
        callback_query: {
          id: 'cq-quick-ans',
          from: { id: chatId },
          message: { message_id: 405, chat: { id: chatId, type: 'private' } },
          data: quickAns,
        },
      });
    } else {
      await bot.handleUpdate({
        update_id: 405,
        message: {
          message_id: 405,
          from: { id: chatId },
          chat: { id: chatId, type: 'private' },
          text: promptMsg.text.includes('whole number') ? '15' : 'Near Bus Stand',
        },
      });
    }
    assert.ok(sent.at(-1)!.text.includes('Added details:'));
  }

  // 4. Confirm draft -> creates single grievance preserving answers and edited location
  await bot.handleUpdate({
    update_id: 406,
    message: {
      message_id: 406,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: 'YES',
    },
  });

  const userTickets = store.getGrievancesNewestFirst().filter((g) => g.citizen_session_id === `TG-${chatId}`);
  assert.equal(userTickets.length, 1);
  const ticket = userTickets[0];
  assert.equal(ticket.taluka, 'Kinwat');
  assert.equal(ticket.locality, 'Ambadi');

  // 5. /mytickets conveys ticket status
  await bot.handleUpdate({
    update_id: 407,
    message: {
      message_id: 407,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: '/mytickets',
    },
  });
  assert.ok(sent.at(-1)!.text.includes(ticket.id));
  assert.ok(sent.at(-1)!.text.includes('Your Filed Grievances'));

  // 6. Citizen asks officer for follow-up under the SAME ticket ID via /ask
  await bot.handleUpdate({
    update_id: 408,
    message: {
      message_id: 408,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/ask ${ticket.id} Please inspect this pipe leak urgently today.`,
    },
  });
  assert.ok(sent.at(-1)!.text.includes(`Follow-up Sent to Officer on Same Ticket: ${ticket.id}`));
  const afterFollowup = store.grievances.get(ticket.id)!;
  assert.equal(afterFollowup.followup_count, 1);
  assert.equal(afterFollowup.messages?.at(-1)?.kind, 'FOLLOWUP');
  assert.equal(store.getGrievancesNewestFirst().filter((g) => g.citizen_session_id === `TG-${chatId}`).length, 1);

  // 7. Officer replies on the same ticket -> citizen /track conveys the recent officer update
  afterFollowup.messages = [
    ...(afterFollowup.messages ?? []),
    {
      message_id: 'MSG-OFF-1',
      grievance_id: ticket.id,
      sender_role: 'OFFICER',
      sender_label: 'Field Engineer Deshmukh',
      kind: 'OFFICER_REPLY',
      body: 'Repair crew dispatched to Ambadi Bus Stand at 4 PM.',
      created_at: new Date().toISOString(),
      audit_log_id: 'LOG-OFF-1',
      rule_id: 'RULE_OFFICER_REPLY_LOGGED',
    },
  ];
  afterFollowup.case_version += 1;
  store.upsertGrievance(afterFollowup);

  await bot.handleUpdate({
    update_id: 409,
    message: {
      message_id: 409,
      from: { id: chatId },
      chat: { id: chatId, type: 'private' },
      text: `/track ${ticket.id}`,
    },
  });
  assert.ok(sent.at(-1)!.text.includes('Latest Officer Updates'));
  assert.ok(sent.at(-1)!.text.includes('Repair crew dispatched to Ambadi Bus Stand at 4 PM.'));
});
