// Disposable production bundle, isolated SQLite file and local test users only.
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { rmSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import net from 'node:net';

// Each suite relies on its own policy version, case count and clock. In particular,
// the queue starts with 800 reports while the browser workflow starts with one.
const suites = [...new Set(process.argv.slice(2))];
if (suites.length > 1) {
  for (const suite of suites) {
    execFileSync(process.execPath, [process.argv[1], suite], { stdio: 'inherit' });
  }
  process.exit(0);
}

const probe = net.createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const base = `http://127.0.0.1:${port}/api/v1`;
const db = `data/smoke-${randomUUID()}.sqlite`;
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(path|systemroot|temp|tmp|windir|userprofile|home|appdata|localappdata|pathext)$/i.test(k),
    ),
  ),
  NODE_ENV: 'production',
  PORT: String(port),
  NYAYAFLOW_HOST: '127.0.0.1',
  NYAYAFLOW_MAX_LAG_MS: '500',
  NYAYAFLOW_AUTH_SECRET: randomUUID(),
  NYAYAFLOW_ADMIN_EMAIL: 'qa@example.invalid',
  NYAYAFLOW_ADMIN_PASSCODE: randomUUID(),
  DOTENV_CONFIG_PATH: `${db}.no-env`,
  NYAYAFLOW_SQLITE_PATH: db,
  NYAYAFLOW_PERSISTENCE: 'sqlite',
  NYAYAFLOW_SEED_DEMO: String(process.argv.includes('--queue')),
  NYAYAFLOW_DEMO_CLOCK: String(process.argv.includes('--timers')),
  WEB_CONCURRENCY: '1',
};
let child;
async function start() {
  child = spawn(process.execPath, ['dist/server/cluster.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Server startup timeout')), 20000);
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(Error(`Server exited: ${code}`));
    });
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('NyayaFlow server running')) {
        clearTimeout(timeout);
        resolve();
      }
    });
  });
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
}
async function api(path, body, token, key) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'X-Idempotency-Key': key } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok && !(key && response.status === 409))
    throw Error(`${path}: HTTP ${response.status} ${await response.text()}`);
  return response.json();
}
try {
  await start();
  const account = { email: 'citizen@example.invalid', full_name: 'Test Citizen', password: randomUUID() };
  const { token } = await api('/auth/register', account);
  const admin = (
    await api('/auth/login', { email: env.NYAYAFLOW_ADMIN_EMAIL, password: env.NYAYAFLOW_ADMIN_PASSCODE })
  ).token;
  const initial = await api('/grievances?limit=1', undefined, admin);
  assert.equal(initial.total, process.argv.includes('--queue') ? 800 : 0);
  if (process.argv.includes('--queue')) {
    assert.equal(initial.scope.pending_review, 66);
    assert.equal((await api('/grievances?status=RESOLVED&limit=1', undefined, admin)).total, 496);
    assert.equal((await api('/grievances', undefined, token)).total, 0);
    execFileSync(process.env.PYTHON || 'python', ['Other_Files/evals/officer_queue.py'], {
      env: { ...process.env, SMOKE_BASE: base, SMOKE_ADMIN: env.NYAYAFLOW_ADMIN_PASSCODE }, stdio: 'inherit',
    });
  }
  const report = {
    citizen_confirmed: true,
    original_text: 'Potholes by the station in Nanded',
    normalized_english_query: 'Road potholes',
    category_id: 'C001',
    taluka: 'Nanded',
    locality: 'Station',
    language: 'en',
    used_deterministic_fallback: true,
  };
  const responses = await Promise.all(
    Array.from({ length: 8 }, () => api('/grievances', report, token, 'offline')),
  );
  const ids = responses.map((r) => r.id).filter(Boolean);
  assert.ok(ids.length);
  assert.equal(new Set(ids).size, 1);
  const files = Object.fromEntries(
    ['grievance_category_master', 'department_directory', 'local_rules', 'fields'].map((f) => [
      `${f}.csv`,
      readFileSync(`Database/fixtures/policy/V2/${f}.csv`, 'utf8'),
    ]),
  );
  const { digest } = await api('/admin/policy/preview', { version: 2, files }, admin);
  await api('/admin/policy/activate', { version: 2, files, digest }, admin);
  const { post } = await api('/forum/posts', {
    title: 'Station crossing', body: 'Please repaint the pedestrian crossing.', category: 'CIVIC_IDEA', taluka: 'Nanded',
  }, token);
  await Promise.all([
    api(`/forum/posts/${post.id}/upvote`, {}, admin),
    api(`/forum/posts/${post.id}/comments`, { body: 'Under review' }, admin),
    api(`/forum/posts/${post.id}/comments`, { body: 'Thank you' }, token),
  ]);
  await stop();
  await start();
  const relogin = await api('/auth/login', account);
  const { items: [thread] } = await api('/forum/posts?q=station%20crossing', undefined, relogin.token);
  assert.equal(thread.id, post.id);
  assert.equal(thread.upvotes, 2);
  assert.deepEqual(thread.upvoted_by, post.upvoted_by);
  assert.deepEqual(thread.comments.map(c => c.body).sort(), ['Thank you', 'Under review']);
  assert.ok(!thread.comments.find(c => c.body === 'Under review').author_user_id);
  console.log('PASS: concurrent comments and vote persisted across restart with private user IDs');
  const same = await api('/grievances', report, relogin.token, 'offline');
  assert.equal(same.id, ids[0]);
  assert.equal(same.department_id, 'D021');
  assert.equal(same.workflow.version, 2);
  assert.equal((await api('/grievances', undefined, token)).total, 1);
  assert.equal((await api('/grievances?limit=1', undefined, admin)).total, initial.total + 1);
  console.log('PASS: 8 parallel retries, V2 activation, process restart, login and replay returned one case');
  for (const test of ['variants', 'repairs', 'offline', 'forum']) {
    if (!process.argv.includes(`--${test}`)) continue;
    execFileSync(process.env.PYTHON || 'python', [`Other_Files/evals/${test}.py`], {
      env: { ...process.env, SMOKE_BASE: base, SMOKE_CITIZEN: account.password,
        ...(test === 'offline' ? { SMOKE_ADMIN: env.NYAYAFLOW_ADMIN_PASSCODE } : {}) }, stdio: 'inherit',
    });
  }
  if (process.argv.includes('--timers')) {
    execFileSync(process.env.PYTHON || 'python', ['Other_Files/evals/timers.py'], {
      env: {...process.env,SMOKE_BASE:base,SMOKE_ADMIN:env.NYAYAFLOW_ADMIN_PASSCODE}, stdio:'inherit',
    });
  }
  if (process.argv.includes('--browser') || process.argv.includes('--desk')) {
    const reviewer = {
      full_name: 'Test Supervisor',
      role: 'SUPERVISOR',
      email: 'supervisor@example.invalid',
      password: randomUUID(),
    };
    await api('/auth/users', reviewer, admin);
    for (const test of ['browser', 'desk']) {
      if (!process.argv.includes(`--${test}`)) continue;
      execFileSync(process.env.PYTHON || 'python', [`Other_Files/evals/${test}.py`], {
        env: {
          ...process.env,
          SMOKE_BASE: base,
          SMOKE_ADMIN: env.NYAYAFLOW_ADMIN_PASSCODE,
          SMOKE_CITIZEN: account.password,
          SMOKE_SUPERVISOR: reviewer.password,
        },
        stdio: 'inherit',
      });
    }
  }
  execFileSync(
    process.env.PYTHON || 'python',
    ['Other_Files/integrations/smoke.py', process.argv.includes('--browser') ? '60' : '40',
      process.argv.includes('--offline') ? '2' : '1'],
    { env: { ...env, NYAYAFLOW_API_URL: base, NYAYAFLOW_API_TOKEN: token }, stdio: 'inherit' },
  );
} finally {
  await stop();
  for (const suffix of ['', '-wal', '-shm']) rmSync(db + suffix, { force: true });
}
