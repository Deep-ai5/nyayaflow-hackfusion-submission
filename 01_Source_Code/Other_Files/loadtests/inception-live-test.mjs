// Live smoke test for Inception Labs mercury-3 (OpenAI-compatible chat completions).
import 'dotenv/config';
const env = process.env;
if (!env.INCEPTION_API_KEY?.trim()) throw Error('Set INCEPTION_API_KEY before opting into this paid probe.');
const API_KEY = env.INCEPTION_API_KEY;
const BASE = (env.INCEPTION_BASE_URL || 'https://api.inceptionlabs.ai/v1').replace(/\/$/, '');
const MODEL = env.INCEPTION_TEXT_MODEL || 'mercury-3';

if (!API_KEY || API_KEY.length < 10) {
  console.error('✗ INCEPTION_API_KEY missing in .env');
  process.exit(1);
}
console.log(`Using model="${MODEL}" base="${BASE}"\n`);

async function post(body, timeoutMs = 120000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    return res;
  } finally {
    clearTimeout(t);
  }
}

async function nonStreamingTest(label, prompt, opts = {}) {
  const body = {
    model: MODEL,
    messages: [{ role: 'user', content: prompt }],
    max_tokens: opts.maxTokens ?? 512,
  };
  if (opts.effort) body.reasoning_effort = opts.effort;

  const t0 = performance.now();
  const res = await post(body, opts.timeoutMs);
  const elapsedMs = performance.now() - t0;
  const text = await res.text();
  if (!res.ok) {
    console.log(`[${label}] HTTP ${res.status} (${Math.round(elapsedMs)}ms)`);
    console.log(`  body: ${text.slice(0, 500)}`);
    return null;
  }
  const data = JSON.parse(text);
  const content = data.choices?.[0]?.message?.content ?? '';
  const usage = data.usage ?? {};
  console.log(`[${label}] HTTP 200 (${Math.round(elapsedMs)}ms)`);
  console.log(`  model: ${data.model ?? '?'} | finish: ${data.choices?.[0]?.finish_reason ?? '?'}`);
  console.log(`  usage: ${JSON.stringify(usage)}`);
  console.log(`  output chars: ${content.length}`);
  return { content, usage, elapsedMs };
}

async function streamingTTFTTest(label, prompt) {
  const body = {
    model: MODEL,
    messages: [{ role: 'user', content: prompt }],
    max_tokens: 256,
    stream: true,
  };
  const t0 = performance.now();
  const res = await post(body);
  if (!res.ok) {
    const text = await res.text();
    console.log(`[${label}] HTTP ${res.status}\n  body: ${text.slice(0, 300)}`);
    return null;
  }
  let firstTokenMs = null;
  let streamedChars = 0;
  let full = '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const payload = t.slice(5).trim();
      if (payload === '[DONE]') continue;
      try {
        const ev = JSON.parse(payload);
        const delta = ev.choices?.[0]?.delta?.content ?? '';
        if (delta) {
          if (firstTokenMs === null) firstTokenMs = performance.now() - t0;
          streamedChars += delta.length;
          full += delta;
        }
      } catch {
        /* skip keepalive / partial */
      }
    }
  }
  console.log(`[${label}] stream done (${Math.round(performance.now() - t0)}ms total)`);
  console.log(`  TTFT: ${firstTokenMs === null ? 'N/A (no content)' : Math.round(firstTokenMs) + 'ms'}`);
  console.log(`  streamed chars: ${streamedChars}`);
  return { full, firstTokenMs };
}

// --- Test 1: plain chat, no reasoning_effort ---
await nonStreamingTest('Test 1 · plain chat (no effort)', 'Say hello in one short sentence.');

// --- Test 2: structured extraction with reasoning_effort=medium ---
{
  const r = await nonStreamingTest('Test 2 · effort=medium structured JSON', [
    'Extract from this complaint: language (mr|hi|en), normalized_english_query, proposed_category_id, ',
    'taluka, urgency (Immediate|High|Medium|Low), sentiment. Return strict JSON only.',
    '\nComplaint: "Wells in Deglur taluka are dry since March; farmers are desperate; water tanker never arrives."',
  ].join(''), { effort: 'medium', maxTokens: 1024 });
  if (r) {
    try {
      const obj = JSON.parse(r.content);
      console.log(`  JSON parse: OK -> ${JSON.stringify(obj).slice(0, 220)}`);
    } catch (e) {
      console.log(`  JSON parse: FAIL (${e.message})`);
      console.log(`  raw: ${r.content.slice(0, 300)}`);
    }
  }
}

// --- Test 3: streaming TTFT ---
await streamingTTFTTest('Test 3 · streaming TTFT', 'Count from 1 to 20, one number per line.');

// --- Test 4: long-input sanity (~100k chars ≈ 25k tokens) ---
{
  const filler = 'The NyayaFlow grievance pipeline handles Nanded district complaints. '.repeat(2500); // ~100k chars
  const prompt = filler + '\n\nWhat is the 7th word of this entire message? Answer with just that word.';
  const r = await nonStreamingTest('Test 4 · long input (~100k chars)', prompt, {
    maxTokens: 1024,
    timeoutMs: 180000,
  });
  if (r) console.log(`  answer: "${r.content.slice(0, 80).replace(/\n/g, ' ')}"`);
}

console.log('\nDone.');
