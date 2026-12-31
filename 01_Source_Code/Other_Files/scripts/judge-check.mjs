// Exercise the bundled local login and REST workflow on loopback. Never use a running instance.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'dotenv';

const config = parse(readFileSync('.env'));
const expected = parse(readFileSync('.env.example'));
for (const name of ['NYAYAFLOW_ADMIN_EMAIL', 'NYAYAFLOW_HOST', 'NYAYAFLOW_AUTH_REQUIRED',
  'NYAYAFLOW_PERSISTENCE', 'NYAYAFLOW_SEED_DEMO', 'NYAYAFLOW_ENABLE_LIVE_ALERTS', 'NYAYAFLOW_ENABLE_TEST_FANOUT']) {
  if (config[name] !== expected[name]) throw Error(`Use the local judging profile for this check (${name}).`);
}
if (config.NYAYAFLOW_ADMIN_PASSCODE?.length < 12 || !config.NYAYAFLOW_ADMIN_PASSCODE ||
    config.NYAYAFLOW_AUTH_SECRET?.length < 32 || !config.NYAYAFLOW_AUTH_SECRET) {
  throw Error('Local .env login is incomplete. Follow 06_Setup_Instructions/Installation_Guide.md.');
}
const report = JSON.parse(readFileSync('../04_Test_Cases/Sample_Test_Data/station-road.json', 'utf8'));
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const { port } = probe.address();
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const database = `data/judge-${randomUUID()}.sqlite`;
// Only import local settings. In particular, no external providers, user-defined
// database URLs or inherited cloud environment are visible to the child process.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|tmpdir|temp|tmp|windir|userprofile|home|appdata|localappdata|pathext)$/i.test(key)));
for (const k of ['NYAYAFLOW_ADMIN_EMAIL', 'NYAYAFLOW_ADMIN_PASSCODE', 'NYAYAFLOW_AUTH_SECRET',
  'NYAYAFLOW_AUTH_REQUIRED', 'NYAYAFLOW_SEED_DEMO', 'NYAYAFLOW_ENABLE_LIVE_ALERTS', 'NYAYAFLOW_ENABLE_TEST_FANOUT']) {
  env[k] = config[k];
}
Object.assign(env, { DOTENV_CONFIG_PATH: `${database}.no-env`, WEB_CONCURRENCY: '1', NODE_ENV: 'production',
  NYAYAFLOW_PERSISTENCE: 'sqlite', NYAYAFLOW_HOST: '127.0.0.1', NYAYAFLOW_SQLITE_PATH: database,
  APP_URL: origin, PORT: String(port) });

const child = spawn(process.execPath, ['dist/server/cluster.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
const closed = once(child, 'close');
async function api(path, token, body, key, retries = 6) {
  const response = await fetch(`${origin}/api/v1${path}`, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }),
      ...(key && { 'X-Idempotency-Key': key }) }, body: JSON.stringify(body),
  });
  // The safety sandbox can briefly trip the local server's load guard. Only
  // repeat requests explicitly rejected before the route handler ran.
  if (response.status === 503 && retries && response.headers.get('retry-after') === '2') {
    const rejection = await response.json();
    if (rejection.rule_id === 'RULE_ADAPTIVE_LOAD_SHEDDING') {
      await delay(2000);
      return api(path, token, body, key, retries - 1);
    }
  }
  if (!response.ok) throw Error(`${path}: HTTP ${response.status}`);
  return response.json();
}
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Startup timed out.')), 30000);
    child.once('exit', code => { clearTimeout(timer); reject(Error(`Server exited: ${code}`)); });
    child.stdout.on('data', chunk => {
      if (chunk.toString().includes(`NyayaFlow server running on ${origin} `)) { clearTimeout(timer); resolve(); }
    });
  });
  const health = await api('/health');
  assert.equal(health.status, 'ok');
  assert.equal(health.persistence, 'sqlite');
  assert.equal(health.autonomy_mode, 'GUARDED');
  const admin = (await api('/auth/login', null,
    { email: env.NYAYAFLOW_ADMIN_EMAIL, password: env.NYAYAFLOW_ADMIN_PASSCODE })).token;
  assert.ok(admin);
  assert.equal((await api('/grievances?limit=1', admin)).total, 800);
  const { notifications } = await api('/officer/notifications/status', admin);
  assert.equal(notifications.live_delivery_enabled, true);
  assert.equal(notifications.any_live_configured, false);
  assert.equal(notifications.manual_alerts_enabled, false);
  console.log('PASS  Local admin login, 800 synthetic cases, guarded SQLite and no external destinations.');
  const email = 'resident@example.invalid';
  const citizen = (await api('/auth/register', null, { full_name: 'Sample Resident', email, password: randomUUID() })).token;
  assert.ok(citizen);
  assert.equal((await api('/grievances', citizen)).total, 0);
  const key = randomUUID();
  const created = await api('/grievances', citizen, report, key);
  const replay = await api('/grievances', citizen, report, key);
  assert.ok(created.id && created.trace_id);
  assert.equal(created.id, replay.id);
  assert.equal(created.status, 'PENDING_HUMAN_REVIEW');
  assert.equal(created.department_id, 'D001');
  assert.equal((await api('/grievances', citizen)).total, 1);
  assert.equal((await api('/grievances?limit=1', admin)).total, 801);
  console.log('PASS  Citizen registration and filing, one reference on replay, officer review required.');
  const trace = await api(`/traces/${encodeURIComponent(created.trace_id)}`);
  assert.equal(trace.privacy_mode, 'PII_REDACTED_COARSE_GEO_ONLY');
  assert.equal(trace.decision_evidence_record.grievance_id, created.id);
  assert.equal(trace.expected_pipeline.length, 5);
  for (const field of [report.locality, email, report.original_text]) assert.ok(!JSON.stringify(trace).includes(field));
  const proof = await api('/safety-proof/run-all', admin, {});
  assert.ok(proof.isolated_sandbox && proof.passed === 10 && proof.total === 10);
  assert.equal((await api('/grievances?limit=1', admin)).total, 801);
  console.log('PASS  Five signed-out decision stages, street withheld and 10 isolated safety checks.');
} finally {
  child.kill();
  await closed;
  for (const suffix of ['', '-wal', '-shm']) rmSync(database + suffix, { force: true });
}
console.log('Temporary database removed. Running alert tests with mock providers.');
