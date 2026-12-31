import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import {
  dispatchManualAlert,
  dispatchToConfiguredChannels,
  escapeHtml,
  formatSafeNotificationMessage,
  getNotificationChannelStatus,
  isSyntheticOrBlockedAddress,
  receiptStatus,
  sendDirectTelegramMessage,
} from './notificationChannels.ts';
import { publicPortalOrigin, verifyPublicTrail } from '../observability/publicTrail.ts';

test('isSyntheticOrBlockedAddress blocks .invalid emails and MOCK-WEBHOOK targets', () => {
  assert.equal(isSyntheticOrBlockedAddress('water.demo@nanded.gov.invalid'), true);
  assert.equal(isSyntheticOrBlockedAddress('MOCK-WEBHOOK-D005'), true);
  assert.equal(isSyntheticOrBlockedAddress(''), true);
  assert.equal(isSyntheticOrBlockedAddress('operator@example.com'), false);
  assert.equal(isSyntheticOrBlockedAddress('123456789'), false);
});

test('formatSafeNotificationMessage redacts PII, suppresses identity-hiding details, and escapes HTML', () => {
  const normal = formatSafeNotificationMessage(
    {
      grievanceId: 'GRV-2026-1001',
      eventTitle: 'Work Order <Dispatched>',
      departmentName: 'Electricity & Roads',
      status: 'WORK_ORDER_DISPATCHED',
      summary: 'Call 9823044556 or test@example.com about <script>alert(1)</script>',
      traceId: 'TRC-abc123',
      identityHiding: false,
    },
    {
      PUBLIC_APP_URL: 'https://legacy.up.railway.app',
      APP_URL: 'https://ais-dev-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app',
    }
  );

  assert.ok(!normal.plainText.includes('9823044556'));
  assert.ok(!normal.plainText.includes('test@example.com'));
  assert.ok(!normal.plainText.includes('railway.app'));
  assert.ok(!normal.plainText.includes('ais-dev-'));
  assert.ok(
    normal.plainText.includes(
      'https://ais-pre-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app/traces/TRC-abc123'
    )
  );
  assert.ok(!normal.safeHtml.includes('railway.app'));
  assert.ok(!normal.safeHtml.includes('ais-dev-'));
  assert.ok(
    normal.safeHtml.includes(
      'https://ais-pre-3q7whkm7xfozdbllwfslnu-887577065647.asia-southeast1.run.app/traces/TRC-abc123'
    )
  );
  assert.ok(!normal.safeHtml.includes('<script>'));
  assert.ok(normal.safeHtml.includes('&lt;script&gt;'));

  const shielded = formatSafeNotificationMessage({
    grievanceId: 'GRV-2026-1003',
    eventTitle: 'Sensitive Routing',
    departmentName: 'District Health',
    status: 'PENDING_HUMAN_REVIEW',
    summary: 'Sunita Deshmukh complaint about Kinwat Hospital',
    identityHiding: true,
  });
  assert.ok(!shielded.plainText.includes('Sunita Deshmukh'));
  assert.ok(shielded.plainText.includes('Sensitive / identity-protected grievance'));
});

test('getNotificationChannelStatus detects configured channels and masks targets without exposing secrets', () => {
  const emptyStatus = getNotificationChannelStatus({});
  assert.equal(emptyStatus.any_live_configured, false);
  assert.equal(emptyStatus.channels.length, 3);

  const liveStatus = getNotificationChannelStatus({
    TELEGRAM_BOT_TOKEN: '123456:SECRET_TOKEN_XYZ',
    TELEGRAM_CHAT_ID: '987654321',
    RESEND_API_KEY: 're_secret_12345',
    NOTIFY_EMAIL_TO: 'operator@example.com',
    TWILIO_ACCOUNT_SID: 'AC123456',
    TWILIO_AUTH_TOKEN: 'secret_twilio_token',
    TWILIO_WHATSAPP_FROM: 'whatsapp:+14155238886',
    TWILIO_WHATSAPP_TO: 'whatsapp:+919876543210',
  });

  assert.equal(liveStatus.any_live_configured, true);
  const serialized = JSON.stringify(liveStatus);
  assert.ok(!serialized.includes('SECRET_TOKEN_XYZ'));
  assert.ok(!serialized.includes('re_secret_12345'));
  assert.ok(!serialized.includes('secret_twilio_token'));
  assert.ok(!serialized.includes('operator@example.com'));
  assert.ok(serialized.includes('nyayaflow@vyroo.in'));
  assert.equal(escapeHtml('<b>hi</b>'), '&lt;b&gt;hi&lt;/b&gt;');
});

test('dispatchManualAlert redacts PII and blocks synthetic .invalid override emails', async () => {
  const res = await dispatchManualAlert(
    {
      channels: ['telegram', 'email'],
      subject: 'Pothole Alert',
      message: 'Inspect Vazirabad road, contact 9823044556 immediately.',
      grievanceId: 'GRV-2026-1001',
      overrideEmailTo: 'officer@nanded.gov.invalid',
    },
    {}
  );

  assert.equal(res.receipts.length, 2);
  assert.ok(!res.formatted.plainText.includes('9823044556'));
  const emailReceipt = res.receipts.find((r) => r.channel === 'email');
  assert.equal(emailReceipt?.ok, false);
  assert.equal(emailReceipt?.http_status, 403);
  assert.ok(emailReceipt?.error?.includes('OutboxFirewall'));
});

test('manual WhatsApp alerts use only the configured operator and redact the message', async t => {
  const env = {
    NYAYAFLOW_ENABLE_TEST_FANOUT: 'true',
    TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'offline-test',
    TWILIO_WHATSAPP_FROM: '+14155238886', TWILIO_WHATSAPP_TO: '+919876543210',
  };
  const sent = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.twilio.com/2010-04-01/Accounts/test/Messages.json');
    const form = new URLSearchParams(String(init.body));
    assert.equal(form.get('To'), 'whatsapp:+919876543210');
    assert.doesNotMatch(form.get('Body')!, /9823044556/);
    return Response.json({}, { status: 201 });
  });
  const message = 'Inspect Vazirabad road, contact 9823044556 immediately.';
  const result = await dispatchManualAlert({ channels: ['whatsapp', 'whatsapp'], message }, env);
  assert.deepEqual(result.receipts.map(r => [r.channel, r.ok]), [['whatsapp', true]]);
  const missing = await dispatchManualAlert({ channels: ['whatsapp'], message }, {});
  assert.equal(missing.receipts[0].ok, false);
  assert.equal(sent.mock.callCount(), 1);
});

const emailEnv = {
  APP_URL: 'https://nyayaflow-production.up.railway.app',
  RESEND_API_KEY: 'offline-test',
  NOTIFY_EMAIL_TO: 'operator@example.com',
  NYAYAFLOW_ENABLE_TEST_FANOUT: 'true',
};
const shareUrl = 'https://smith.langchain.com/public/test-share/r';
const ticket = { grievanceId: 'GRV-case', traceId: 'TRC-case', langsmithShare: async () => shareUrl };
const publicRun = { inputs: { grievance_id: ticket.grievanceId }, extra: { metadata: { nyayaflow_trace_id: ticket.traceId } } };

test('manual and outbox case emails contain the same signed-out, case-matched link in both Resend parts', async t => {
  const sent: Array<{ html: string; text: string; subject: string }> = [];
  t.mock.method(https, 'request', (opts: https.RequestOptions, callback: (response: EventEmitter) => void) => {
    assert.equal(opts.hostname, 'api.resend.com');
    return Object.assign(new EventEmitter(), {
      write: (body: string) => sent.push(JSON.parse(body)),
      end() {
        const response = Object.assign(new EventEmitter(), { statusCode: 200 });
        callback(response);
        response.emit('end');
      },
    });
  });
  const reads = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.smith.langchain.com/api/v1/public/test-share/run');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(init.headers, { Accept: 'application/json' });
    return Response.json(publicRun);
  });
  const summary = `Update ${emailEnv.APP_URL}/officer https://smith.langchain.com/o/default/projects/p/test 9823044556`;
  const manual = await dispatchManualAlert({ ...ticket, channels: ['email'], message: summary }, emailEnv);
  const automatic = await dispatchToConfiguredChannels({ ...ticket, eventTitle: 'Dispatch', summary }, emailEnv);
  assert.equal(manual.receipts[0].ok, true);
  assert.equal(automatic[0].ok, true);
  assert.equal(reads.mock.callCount(), 2);
  assert.equal(sent.length, 2);
  for (const mail of sent) {
    assert.deepEqual(mail.html.match(/https?:\/\/[^"\s]+/g), [shareUrl]);
    assert.deepEqual(mail.text.match(/https?:\/\/\S+/g), [shareUrl]);
    assert.ok(mail.html.includes(`href="${shareUrl}"`));
    assert.doesNotMatch(JSON.stringify(mail), /railway|9823044556|\/officer|\/projects\//);
  }
});

test('no case mail for missing, private, protected, mismatched or unavailable shares', async t => {
  const send = t.mock.method(https, 'request', () => assert.fail('unverified email'));
  const read = t.mock.method(globalThis, 'fetch', async () => Response.json(publicRun));
  const manual = async (url: string | null, identityHiding = false) => {
    const res = await dispatchManualAlert({ ...ticket, langsmithShare: async () => url, identityHiding,
      channels: ['email'], message: 'Update' }, emailEnv);
    assert.equal(res.receipts[0].ok, false);
    assert.match(res.receipts[0].error!, /public audit trail/);
    assert.doesNotMatch(res.formatted.safeHtml, /href=/);
  };
  for (const url of [null, '/traces/TRC-case', emailEnv.APP_URL, 'https://smith.langchain.com/o/default/projects/p/test',
    'https://cloud.langfuse.com/project/x/traces/1', 'https://wrong.example/public/tok/r', `${shareUrl}?redirect=login`]) {
    await manual(url);
  }
  await manual(shareUrl, true);
  assert.equal(read.mock.callCount(), 0);
  read.mock.mockImplementation(async () => Response.json({ ...publicRun, inputs: { grievance_id: 'OTHER' } }));
  await manual(shareUrl);
  read.mock.mockImplementation(async () => Response.json({ ...publicRun, extra: { metadata: { nyayaflow_trace_id: 'OTHER' } } }));
  await manual(shareUrl);
  read.mock.mockImplementation(async () => { throw Error('share revoked'); });
  const auto = await dispatchToConfiguredChannels({ ...ticket, eventTitle: 'Dispatch', summary: 'Update' }, emailEnv);
  assert.equal(auto[0].ok, false);
  assert.equal(send.mock.callCount(), 0);
});

test('a configured public portal must serve this trace and its page without a login redirect', async t => {
  for (const origin of [emailEnv.APP_URL, 'https://a.RAILWAY.app./', 'https://foo.railway.com', 'http://localhost:3000',
    'https://127.0.0.1', 'https://user@portal.example.com', 'https://smith.langchain.com/o/default']) {
    assert.equal(publicPortalOrigin({ PUBLIC_APP_URL: origin }), undefined);
  }
  const portal = 'https://portal.example.com';
  const env = { ...emailEnv, PUBLIC_APP_URL: emailEnv.APP_URL, SHARED_APP_URL: portal };
  const api = `${portal}/api/v1/traces/${ticket.traceId}`;
  const page = `${portal}/traces/${ticket.traceId}`;
  const detail = { trace_id: ticket.traceId, privacy_mode: 'PII_REDACTED_COARSE_GEO_ONLY',
    decision_evidence_record: { grievance_id: ticket.grievanceId } };
  const remote = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === api) return Response.json(detail);
    assert.equal(url, page);
    return new Response('<title>NyayaFlow</title><div id="root"></div>', { headers: { 'content-type': 'text/html' } });
  });
  assert.equal((await verifyPublicTrail(ticket, env))?.url, page);
  remote.mock.mockImplementation(async (url: string) => {
    if (url === api) return Response.json(detail);
    if (url === page) return Response.redirect(`${portal}/login`);
    return Response.json(publicRun);
  });
  assert.equal((await verifyPublicTrail(ticket, env))?.url, shareUrl);
  remote.mock.mockImplementation(async () => Response.json({ ...detail, trace_id: 'OTHER' }));
  assert.equal(await verifyPublicTrail(ticket, env), null);
});

test('production enables configured Telegram and Resend operator alerts independently of the test flag', () => {
  const env = { NODE_ENV: 'production', NYAYAFLOW_ENABLE_TEST_FANOUT: 'false',
    TELEGRAM_BOT_TOKEN: 'offline', TELEGRAM_CHAT_ID: '123456789', RESEND_API_KEY: 'offline',
    NOTIFY_EMAIL_TO: '', NYAYAFLOW_ADMIN_EMAIL: 'desk@example.com' };
  const status = getNotificationChannelStatus(env);
  assert.equal(status.manual_alerts_enabled, true);
  assert.deepEqual(status.channels.filter(c => c.configured).map(c => c.channel), ['telegram', 'email']);
  assert.equal(getNotificationChannelStatus({ ...env, NYAYAFLOW_ENABLE_LIVE_ALERTS: 'false' }).manual_alerts_enabled, false);
});

test('a Resend key alone cannot enable delivery, and manual alerts require opt-in', () => {
  const status = getNotificationChannelStatus({ RESEND_API_KEY: 'offline-test' });
  assert.equal(status.channels.find(c => c.channel === 'email')?.configured, false);
  assert.equal(status.manual_alerts_enabled, false);
  assert.equal(getNotificationChannelStatus(emailEnv).manual_alerts_enabled, true);
});

const telegramEnv = {
  NODE_ENV: 'production', TELEGRAM_BOT_TOKEN: 'offline-test', TELEGRAM_CHAT_ID: '-1001234567',
};

test('production and Cloud Run enable configured alerts; tests require a separate opt-in', () => {
  const status = (env: NodeJS.ProcessEnv) => getNotificationChannelStatus({ ...telegramEnv, ...env });
  assert.equal(status({}).manual_alerts_enabled, true);
  assert.equal(status({ NODE_ENV: 'development' }).manual_alerts_enabled, false);
  assert.equal(status({ NODE_ENV: '', K_SERVICE: 'desk' }).manual_alerts_enabled, true);
  for (const runner of [{ NODE_ENV: 'test' }, { NODE_TEST_CONTEXT: 'child-v8' }]) {
    const env = { ...runner, NYAYAFLOW_ENABLE_LIVE_ALERTS: 'true', K_SERVICE: 'desk' };
    assert.equal(status(env).live_delivery_enabled, false);
    assert.equal(status({ ...env, NYAYAFLOW_ENABLE_TEST_FANOUT: 'true' }).manual_alerts_enabled, true);
  }
  const readOnly = getNotificationChannelStatus(telegramEnv, true);
  assert.equal(readOnly.any_live_configured, true);
  assert.equal(readOnly.live_delivery_enabled, false);
  assert.equal(readOnly.manual_alerts_enabled, false);
  assert.match(readOnly.disabled_reason!, /read-only/i);
});

test('shutdown overrides opt-in for manual, automatic and direct sends before any external lookup', async t => {
  const env = { ...telegramEnv, NYAYAFLOW_ENABLE_TEST_FANOUT: 'true', NYAYAFLOW_ENABLE_LIVE_ALERTS: 'false' };
  const post = t.mock.method(https, 'request', () => assert.fail('delivery paused'));
  const lookup = t.mock.method(globalThis, 'fetch', () => assert.fail('delivery paused'));
  const result = await dispatchManualAlert({ ...ticket, channels: ['telegram'], message: 'Update' }, env);
  assert.equal(result.receipts[0].ok, false);
  assert.equal(result.publicTrailUrl, null);
  assert.deepEqual(await dispatchToConfiguredChannels({ ...ticket, eventTitle: 'Update', summary: 'Work' }, env), []);
  assert.equal(await sendDirectTelegramMessage('12345', 'Update', undefined, env), null);
  assert.equal(post.mock.callCount(), 0);
  assert.equal(lookup.mock.callCount(), 0);
});

function mockTelegram(t: TestContext, reply = () => ({ status: 200, body: '{"ok":true}' })) {
  const sent: { chat_id: string; text: string }[] = [];
  t.mock.method(https, 'request', (opts: https.RequestOptions, callback: (response: EventEmitter) => void) => {
    assert.equal(opts.hostname, 'api.telegram.org');
    return Object.assign(new EventEmitter(), {
      write: (body: string) => sent.push(JSON.parse(body)),
      end() {
        const { status, body } = reply();
        const response = Object.assign(new EventEmitter(), { statusCode: status });
        callback(response);
        response.emit('data', Buffer.from(body));
        response.emit('end');
      },
    });
  });
  return sent;
}

test('Telegram targets the selected audience and never falls back to the operator for a missing private chat', async t => {
  const sent = mockTelegram(t);
  const citizen = '123456789';
  const send = (telegramAudience: 'operator' | 'citizen', extraTelegramChatId?: string) => dispatchManualAlert({
    channels: ['telegram'], message: 'Road update', telegramAudience, extraTelegramChatId,
  }, telegramEnv);
  for (const audience of ['operator', 'citizen'] as const) {
    const { receipts } = await send(audience, citizen);
    assert.deepEqual(receipts.map(r => [r.audience, r.ok]), [[audience, true]]);
  }
  for (const invalid of [undefined, '-12345', '@channel', '0']) {
    const { receipts } = await send('citizen', invalid);
    assert.deepEqual(receipts.map(r => [r.audience, r.ok]), [['citizen', false]]);
  }
  assert.deepEqual(sent.map(m => m.chat_id), [telegramEnv.TELEGRAM_CHAT_ID, citizen]);
});

test('Telegram HTTP 200 with ok:false is rejected per audience, with redacted messages and receipts', async t => {
  let count = 0;
  const sent = mockTelegram(t, () => ({ status: 200, body: JSON.stringify(++count === 1
    ? { ok: true } : { ok: false, description: 'Rejected contact reporter@example.com 9876543210' }) }));
  const { receipts } = await dispatchManualAlert({
    channels: ['telegram', 'telegram'], extraTelegramChatId: '123456789',
    subject: 'Repair for reporter@example.com', message: 'Road update 9876543210 https://private.example.com/notes',
  }, telegramEnv);
  assert.deepEqual(sent.map(m => m.chat_id), [telegramEnv.TELEGRAM_CHAT_ID, '123456789']);
  for (const { text } of sent) {
    assert.match(text, /Road update/);
    assert.doesNotMatch(text, /reporter@example|9876543210|private\.example/);
  }
  assert.deepEqual(receipts.map(r => [r.audience, r.http_status, r.ok]), [['operator', 200, true], ['citizen', 200, false]]);
  assert.equal(receiptStatus(receipts), 'PARTIAL');
  assert.ok(receipts[1].error);
  assert.doesNotMatch(JSON.stringify(receipts), /reporter@example|9876543210|123456789|-1001234567|offline-test/);
});

test('direct Telegram acceptance requires both a successful HTTP status and a boolean ok:true', async t => {
  let reply = { status: 200, body: '' };
  const sent = mockTelegram(t, () => reply);
  for (const [status, body, accepted] of [
    [200, '{}', false], [200, '{"ok":"true"}', false], [200, 'not JSON', false],
    [503, '{"ok":true}', false], [200, '{"ok":true}', true],
  ] as const) {
    reply = { status, body };
    const result = await sendDirectTelegramMessage('12345', 'Call 9876543210', undefined, telegramEnv);
    assert.equal(result?.http_status, status);
    assert.equal(result?.ok, accepted);
  }
  assert.equal(await sendDirectTelegramMessage('-12345', 'Update', undefined, telegramEnv), null);
  assert.equal(sent.length, 5);
  for (const m of sent) assert.doesNotMatch(m.text, /9876543210/);
});
