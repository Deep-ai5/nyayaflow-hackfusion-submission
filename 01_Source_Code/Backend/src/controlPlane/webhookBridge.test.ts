import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTestWebhookUrl } from './webhookBridge.ts';

test('validateTestWebhookUrl blocks HTTP, loopback, private IPs, metadata, and .invalid hosts', () => {
  const blockedUrls = [
    '',
    'http://webhook.site/abc',
    'https://localhost:3000/hook',
    'https://127.0.0.1/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/internal',
    'https://192.168.1.20/hook',
    'https://172.16.0.9/hook',
    'https://[::1]/hook',
    'https://demo-grievance.example.invalid/webhook',
    'https://user:pass@webhook.site/abc',
  ];

  for (const url of blockedUrls) {
    const res = validateTestWebhookUrl(url);
    assert.equal(res.valid, false, `Expected "${url}" to be rejected`);
  }
});

test('validateTestWebhookUrl allows public HTTPS webhook targets (webhook.site, Zapier, n8n)', () => {
  const allowedUrls = [
    'https://webhook.site/12345678-abcd-ef00',
    'https://hooks.zapier.com/hooks/catch/12345/abcdef/',
    'https://n8n.example.org/webhook/nyayaflow-demo',
  ];

  for (const url of allowedUrls) {
    const res = validateTestWebhookUrl(url);
    assert.equal(res.valid, true, `Expected "${url}" to be accepted: ${res.reason}`);
    assert.ok(res.normalizedUrl?.startsWith('https://'));
  }
});
