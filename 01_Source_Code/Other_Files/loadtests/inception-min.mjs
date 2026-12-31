// Minimal single-call smoke test for Inception mercury-3 (lowest possible spend).
import 'dotenv/config';
const env = process.env;
if (!env.INCEPTION_API_KEY?.trim()) throw Error('Set INCEPTION_API_KEY before opting into this paid probe.');
const base = (env.INCEPTION_BASE_URL || 'https://api.inceptionlabs.ai/v1').replace(/\/$/, '');
const model = env.INCEPTION_TEXT_MODEL || 'mercury-3';

const t0 = performance.now();
const res = await fetch(`${base}/chat/completions`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.INCEPTION_API_KEY}` },
  body: JSON.stringify({
    model,
    messages: [{ role: 'user', content: 'Say hi in 5 words or fewer.' }],
    max_tokens: 64,
  }),
});
const data = await res.json();
console.log(JSON.stringify({
  status: res.status,
  model: data.model,
  latency_ms: Math.round(performance.now() - t0),
  finish: data.choices?.[0]?.finish_reason,
  content: data.choices?.[0]?.message?.content,
  usage: data.usage,
}, null, 2));
