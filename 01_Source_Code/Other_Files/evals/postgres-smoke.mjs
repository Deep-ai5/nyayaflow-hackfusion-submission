// Opt in: node Other_Files/evals/postgres-smoke.mjs --pg-bin /absolute/path/to/pgsql/bin
// Windows: node Other_Files/evals/postgres-smoke.mjs --pg-bin "C:\path to\pgsql\bin"
// Add --redis-bin /absolute/path/to/redis/bin to run the two-replica scenario
// instead of the PostgreSQL-only restart scenario. Supply the directory containing
// redis-server (tested with Redis-8.12.2-Windows-x64-cygwin), never a server URL.
// Both modes check snapshot visibility and race two demo startups in a separate DB.
// Prerequisites: Node 24, installed project dependencies (including esbuild), an
// unprivileged OS account, and local initdb/pg_ctl/postgres with matching pgvector
// (HNSW support). No running server, client build, network download or .env needed.
// Windows x64 reference: @embedded-postgres/windows-x64@16.16.0-beta.19, using
// package/native/bin. In that disposable distribution, copy Library/lib/vector.dll
// and Library/share/extension/vector* from conda-forge win-64 pgvector 0.7.3
// h04e60ba_0 (built for PG16) into native/lib and native/share/extension respectively.
// Only the generated cluster gets the Supabase NOLOGIN roles. Its bootstrap user
// owns the schema; this checks persistence and concurrency, not client RLS access.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { buildSync } from 'esbuild';
import { Redis } from 'ioredis';
import pg from 'pg';

const [, , flag, bin, redisFlag, redisBin] = process.argv;
const localPath = (path) => path && isAbsolute(path) && !/^[\\/]{2}/.test(path);
const withRedis = process.argv.length === 6 && redisFlag === '--redis-bin' && localPath(redisBin);
if (flag !== '--pg-bin' || !localPath(bin) || (process.argv.length !== 4 && !withRedis)) {
  console.error('Usage: node Other_Files/evals/postgres-smoke.mjs --pg-bin <absolute local PostgreSQL bin directory> [--redis-bin <absolute local Redis bin directory>]');
  process.exit(2);
}
const executable = (name, dir = bin) => join(dir, name + (process.platform === 'win32' ? '.exe' : ''));
for (const name of ['initdb', 'postgres', 'pg_ctl']) fs.accessSync(executable(name), fs.constants.X_OK);
if (redisBin) fs.accessSync(executable('redis-server', redisBin), fs.constants.X_OK);

const root = resolve(import.meta.dirname, '../..');
const host = '127.0.0.1';
async function freePort() {
  const probe = net.createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

// Allowlist the OS environment before importing the production repository singleton.
// In particular no PG*, DATABASE_URL, provider credentials or proxy settings survive.
for (const key of Object.keys(process.env)) {
  if (!/^(path|systemroot|windir|pathext|tmpdir|tmp|temp)$/i.test(key)) delete process.env[key];
}
const work = fs.mkdtempSync(join(tmpdir(), 'nyayaflow-pg-'));
const data = join(work, 'data');
const pidFile = join(data, 'postmaster.pid');
const env = { ...process.env, HOME: work, USERPROFILE: work, APPDATA: work, LOCALAPPDATA: work };
const user = `smoke_${randomUUID().replaceAll('-', '')}`;
const password = randomUUID();
const database = 'postgres'; // Empty database created by this run's initdb.
const run = (name, args) => execFileSync(executable(name), args, { cwd: work, env, stdio: 'inherit' });
const control = (...args) => run('pg_ctl', ['-D', data, '-w', '-t', '20', ...args]);
const children = new Set();
let sql, repository, redis;
const interrupted = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => interrupted.abort(Error(`Interrupted by ${signal}`)));
}

async function startPostgres() {
  const port = await freePort();
  interrupted.signal.throwIfAborted();
  fs.writeFileSync(join(work, 'pw'), password, { mode: 0o600 });
  run('initdb', ['-D', data, '-U', user, '--pwfile=pw', '-A', 'scram-sha-256', '--locale=C', '-E', 'UTF8']);
  fs.unlinkSync(join(work, 'pw'));
  fs.appendFileSync(join(data, 'postgresql.conf'),
    `\nlisten_addresses = '${host}'\nport = ${port}\nunix_socket_directories = ''\n`);
  control('-l', join(work, 'postgres.log'), 'start');
  const pidInfo = fs.readFileSync(pidFile, 'utf8').split(/\r?\n/);
  assert.equal(Number(pidInfo[3]), port);
  assert.equal(fs.realpathSync(pidInfo[1]), fs.realpathSync(data));
  sql = new pg.Client({ host, port, user, password, database, ssl: false, connectionTimeoutMillis: 5000 });
  sql.on('error', (err) => console.error('Disposable database disconnected:', err.message));
  await sql.connect();
  const { rows: [identity] } = await sql.query(`SELECT current_user, inet_server_addr() AS addr,
    current_setting('data_directory') AS dir, current_setting('server_version') AS version,
    (SELECT default_version FROM pg_available_extensions WHERE name='vector') AS vector`);
  // Verify cluster identity before any DDL, including cluster-wide CREATE ROLE.
  assert.equal(identity.current_user, user);
  assert.equal(identity.addr, host);
  assert.equal(fs.realpathSync(identity.dir), fs.realpathSync(data));
  assert.ok(identity.vector, 'pgvector is missing from the supplied PostgreSQL distribution');
  console.log(`PostgreSQL ${identity.version}, pgvector ${identity.vector}`);
  await sql.query('CREATE ROLE service_role NOLOGIN; CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN');
  return `postgresql://${user}:${password}@${host}:${port}/${database}?sslmode=disable`;
}

async function checkMigrations() {
  // Roll back the numbered migrations so production startup also tests a blank schema.
  const dir = join(work, 'Database/supabase/migrations');
  const files = fs.readdirSync(dir).filter((f) => /^\d+.*\.sql$/.test(f)).sort();
  assert.ok(files.length >= 5);
  await sql.query('BEGIN');
  try {
    for (const file of files) await sql.query(fs.readFileSync(join(dir, file), 'utf8'));
    await checkSchema();
  } finally {
    await sql.query('ROLLBACK');
  }
  assert.equal((await sql.query("SELECT to_regclass('public.nyayaflow_records') AS tbl")).rows[0].tbl, null);
  console.log(`PASS: ${files.length} numbered migrations`);
}

async function checkSchema() {
  const result = await sql.query(`SELECT to_regclass('public.nyayaflow_submission_key') AS idx,
    to_regclass('public.nyayaflow_sync_xid') AS sync_idx
    FROM pg_extension WHERE extname='vector'`);
  assert.ok(result.rows[0]?.idx, 'Expected pgvector and submission uniqueness index');
  assert.ok(result.rows[0]?.sync_idx, 'Expected replica sync index');
}

function prepareServer() {
  fs.cpSync(join(root, 'Database/supabase'), join(work, 'Database/supabase'), { recursive: true });
  const assets = 'Database/seed';
  fs.cpSync(join(root, assets), join(work, assets), {
    recursive: true, filter: (path) => fs.statSync(path).isDirectory() || path.endsWith('.csv'),
  });
  fs.mkdirSync(join(work, 'dist/client'), { recursive: true });
  // Select production static serving without invoking Vite or touching the client build.
  fs.writeFileSync(join(work, 'dist/client/index.html'), '<!doctype html>');
  fs.symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'junction');
  buildSync({ entryPoints: [join(root, 'Backend/src/cluster.ts')], bundle: true, platform: 'node',
    format: 'esm', packages: 'external', outfile: join(work, 'cluster.mjs') });
  // Production listens on all interfaces. Restrict this child before any app imports.
  fs.writeFileSync(join(work, 'local.cjs'), `
    const net = require('node:net');
    const ports = [process.env.DATABASE_URL, process.env.REDIS_URL]
      .filter(Boolean).map(url => Number(new URL(url).port));
    const listen = net.Server.prototype.listen;
    net.Server.prototype.listen = function (port, host, ...args) {
      return listen.call(this, port, '127.0.0.1', ...args);
    };
    const connect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...args) {
      const options = Array.isArray(args[0]) ? args[0] : args;
      const { host, port } = typeof options[0] === 'object' ? options[0] : { port: options[0], host: options[1] };
      if (host !== '127.0.0.1' || !ports.includes(Number(port)))
        throw Error('Smoke server may connect only to its disposable services');
      return connect.apply(this, args);
    };
  `);
}

async function launch(name, command, args, cwd, childEnv, ready) {
  interrupted.signal.throwIfAborted();
  const child = spawn(command, args, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'inherit'] });
  children.add(child);
  child.once('exit', () => children.delete(child));
  await new Promise((done, reject) => {
    const timer = setTimeout(() => finish(Error(`${name} startup timeout`)), 20000);
    const abort = () => finish(interrupted.signal.reason);
    function finish(error) {
      clearTimeout(timer);
      interrupted.signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else done();
    }
    interrupted.signal.addEventListener('abort', abort, { once: true });
    child.once('error', finish);
    child.once('exit', (code) => finish(Error(`${name} exited: ${code}`)));
    let output = '';
    child.stdout.on('data', function onData(chunk) {
      output = (output + chunk).slice(-4096);
      if (!output.includes(ready)) return;
      child.stdout.off('data', onData);
      child.stdout.resume();
      finish();
    });
  });
  return child;
}

async function stopChildren() {
  await Promise.all([...children].map(async (child) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, 'exit');
    child.kill('SIGKILL'); // Model abrupt loss of the app process, including in-memory caches.
    await exit;
  }));
}

async function startRedis() {
  const port = await freePort();
  const secret = randomUUID();
  const dir = join(work, 'redis');
  fs.mkdirSync(dir);
  // Relative paths also work under Cygwin. Keep the password out of the command line.
  fs.writeFileSync(join(dir, 'redis.conf'), [
    `bind ${host}`, `port ${port}`, 'protected-mode yes', `requirepass ${secret}`,
    'daemonize no', 'dir .', 'pidfile redis.pid', 'save ""', 'appendonly no', '',
  ].join('\n'), { mode: 0o600 });
  await launch('Redis', executable('redis-server', redisBin), ['redis.conf'], dir, env, 'Ready to accept connections');
  fs.unlinkSync(join(dir, 'redis.conf'));
  const pid = Number(fs.readFileSync(join(dir, 'redis.pid'), 'utf8'));
  assert.ok(Number.isInteger(pid) && pid > 0);
  redis = new Redis({ host, port, password: secret, lazyConnect: true, retryStrategy: () => null,
    connectTimeout: 5000, commandTimeout: 5000, maxRetriesPerRequest: 0 });
  await redis.connect();
  const info = await redis.info('server');
  // Cygwin's process ID may differ from the Windows child PID.
  assert.equal(Number(/^process_id:(\d+)/m.exec(info)?.[1]), pid);
  assert.equal(Number(/^tcp_port:(\d+)/m.exec(info)?.[1]), port);
  assert.deepEqual(await redis.config('GET', 'bind'), ['bind', host]);
  assert.equal(await redis.ping(), 'PONG');
  assert.equal(await redis.dbsize(), 0);
  console.log(`Redis ${/^redis_version:(\S+)/m.exec(info)[1]} (empty, authenticated, loopback only)`);
  return `redis://:${secret}@${host}:${port}`;
}

async function storedCase(id) {
  const { rows } = await sql.query("SELECT payload FROM nyayaflow_records WHERE record_type='grievance'");
  const ledger = await sql.query('SELECT ticket_id, payload FROM nyayaflow_grievances');
  assert.equal(rows.length, 1);
  assert.equal(ledger.rowCount, 1);
  assert.equal(rows[0].payload.id, id);
  assert.equal(ledger.rows[0].ticket_id, id);
  assert.deepEqual(ledger.rows[0].payload, rows[0].payload);
  return rows[0].payload;
}

async function ensureRepository(appEnv) {
  const { PgRepository } = await import('../../Backend/src/db/pgRepository.ts');
  repository ??= new PgRepository(appEnv);
  assert.ok(await repository.ensureReady());
}

async function raceWriters(appEnv, original) {
  await ensureRepository(appEnv);
  const write = (landmark) => repository.commitRecordsBatch([{
    record_id: original.id, record_type: 'grievance', updated_at: new Date().toISOString(),
    payload: { ...original, landmark, case_version: original.case_version + 1 },
  }], { expectedCase: { id: original.id, version: original.case_version } });
  const labels = ['Station', 'Bus stop'];
  const results = await Promise.allSettled(labels.map(write));
  const winner = results.findIndex((r) => r.status === 'fulfilled');
  assert.ok(winner >= 0, `No successful writer: ${results.map((r) => r.reason).join(', ')}`);
  assert.equal(results[winner].value, 1);
  assert.match(results[1 - winner].reason?.message ?? '', /Concurrent case update/);
  const after = await storedCase(original.id);
  assert.equal(after.case_version, original.case_version + 1);
  assert.equal(after.landmark, labels[winner]);
  console.log(`PASS: one committed writer and one version conflict at v${original.case_version}`);
}

function productionEnv(url) {
  return {
    ...env, NODE_ENV: 'production', WEB_CONCURRENCY: '1',
    DATABASE_URL: url, NYAYAFLOW_PERSISTENCE: 'postgres', NYAYAFLOW_REQUIRE_SHARED_DB: 'true',
    NYAYAFLOW_AUTH_SECRET: randomUUID(), NYAYAFLOW_ADMIN_EMAIL: 'qa@example.invalid',
    NYAYAFLOW_ADMIN_PASSCODE: randomUUID(), NYAYAFLOW_MAX_LAG_MS: '500', DOTENV_CONFIG_PATH: 'no-env',
  };
}

async function startServer(appEnv) {
  const name = appEnv.RAILWAY_REPLICA_ID ?? 'server';
  const { pid } = await launch(name, process.execPath, ['--require', './local.cjs', 'cluster.mjs'],
    work, appEnv, 'NyayaFlow server running');
  async function request(path, body, token, key) {
    const route = path === '/healthz' ? path : `/api/v1/${path}`;
    const response = await fetch(`http://${host}:${appEnv.PORT}${route}`, {
      method: body ? 'POST' : 'GET', redirect: 'error',
      signal: AbortSignal.any([interrupted.signal, AbortSignal.timeout(10000)]),
      headers: { 'content-type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }),
        ...(key && { 'X-Idempotency-Key': key }) }, body: JSON.stringify(body),
    });
    assert.match(response.headers.get('content-type') ?? '', /application\/json/,
      `${name} ${path}: HTTP ${response.status}, expected JSON`);
    return { status: response.status, result: await response.json() };
  }
  async function api(path, body, token, expected = 200, key) {
    const { status, result } = await request(path, body, token, key);
    assert.equal(status, expected, `${name} ${path}: HTTP ${status} ${result.error ?? ''}`);
    return result;
  }
  return { name, pid, api, request };
}

const account = { email: 'citizen@example.invalid', full_name: 'Test Citizen', password: randomUUID() };
const report = {
  citizen_confirmed: true, original_text: 'Potholes by the station in Nanded',
  normalized_english_query: 'Road potholes', category_id: 'C001', taluka: 'Nanded',
  locality: 'Station', language: 'en', used_deterministic_fallback: true,
};

async function activateV2(api, adminToken, id) {
  const files = Object.fromEntries(['grievance_category_master', 'department_directory', 'local_rules', 'fields']
    .map((name) => [`${name}.csv`, fs.readFileSync(join(root, `Database/fixtures/policy/V2/${name}.csv`), 'utf8')]));
  const policy = { version: 2, files };
  const { digest, changes } = await api('admin/policy/preview', policy, adminToken);
  assert.deepEqual(changes.map((c) => [c.id, c.to]), [[id, 'D021']]);
  const activation = await api('admin/policy/activate', { ...policy, digest }, adminToken);
  assert.equal(activation.active, true);
  return digest;
}

async function listCases({ api, name }, token, expected) {
  const cases = [];
  for (let offset = 0; offset < expected; offset += 200) {
    const page = await api(`grievances?limit=200&offset=${offset}`, undefined, token);
    // The very first response must include the entire commit in its total.
    assert.equal(page.total, expected, `${name}: grievance count at offset ${offset}`);
    cases.push(...page.items);
  }
  assert.equal(cases.length, expected, `${name}: paginated grievance count`);
  return cases;
}

async function snapshotSmoke(appEnv, readers, original) {
  await ensureRepository(appEnv);
  const before = await repository.captureSnapshot();
  const late = { ...original, case_version: original.case_version + 1, landmark: 'Late commit' };
  // Tie the batch timestamps, but keep the original case on the first list page.
  const batchTime = new Date().toISOString();
  const submittedAt = new Date(Date.parse(original.submitted_at) - 1000).toISOString();
  const batch = Array.from({ length: 501 }, (_, i) => {
    const id = `GRV-SYNC-${i + 1}`;
    return { record_id: id, record_type: 'grievance', updated_at: batchTime,
      payload: { ...original, id, trace_id: `TRC-${id}`, submitted_at: submittedAt,
        submission_key: undefined, submission_digest: undefined } };
  });
  const ids = batch.map((r) => r.record_id).sort();
  const allIds = [...ids, original.id].sort();
  const changedIds = (delta) => delta.rows.filter((r) => r.record_type === 'grievance').map((r) => r.record_id).sort();
  async function checkLists(expected) {
    for (const reader of readers) {
      const cases = await listCases(reader, reader.token, allIds.length);
      assert.deepEqual(cases.map((g) => g.id).sort(), allIds, `${reader.name}: missing or repeated case`);
      const { id, case_version, landmark } = cases[0];
      assert.deepEqual([id, case_version, landmark], [expected.id, expected.case_version, expected.landmark],
        `${reader.name}: first page must show the committed revision`);
    }
  }

  // Write first to allocate the older XID. Backdate the update beyond the old
  // timestamp overlap, then advance each reader's snapshot while it is pending.
  await sql.query('BEGIN');
  let visible;
  try {
    const { rows: [pending] } = await sql.query(`UPDATE nyayaflow_records
      SET payload=$2, updated_at=now()-interval '1 hour' WHERE record_id=$1 RETURNING sync_xid::text AS xid`,
      [late.id, late]);
    assert.equal((await sql.query('UPDATE nyayaflow_grievances SET payload=$2 WHERE ticket_id=$1', [late.id, late])).rowCount, 1);
    assert.equal(await repository.commitRecordsBatch(batch), ids.length);
    const { rows } = await sql.query(`SELECT DISTINCT sync_xid::text AS xid FROM nyayaflow_records
      WHERE record_id=ANY($1::text[])`, [ids]);
    assert.equal(rows.length, 1, 'All 501 cases must commit in one transaction');
    assert.ok(BigInt(pending.xid) < BigInt(rows[0].xid), 'The pending update must have the older transaction ID');
    visible = await repository.changesSince(before);
    assert.deepEqual(changedIds(visible), ids);
    await checkLists(original);
    await sql.query('COMMIT');
  } catch (error) {
    await sql.query('ROLLBACK');
    throw error;
  }
  const after = await repository.changesSince(visible.cursor);
  assert.deepEqual(changedIds(after), [late.id]);
  await checkLists(late);
  assert.deepEqual(changedIds(await repository.changesSince(after.cursor)), []);
  console.log(`PASS: 501 cases in one commit, then the earlier transaction's update visible on ${readers.map((r) => r.name).join(', ')}`);
}

async function checkSeedStorage(db) {
  const { rows } = await db.query(`SELECT record_type, sync_xid::text AS xid, count(*)::int AS n
    FROM nyayaflow_records GROUP BY record_type, sync_xid`);
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.record_type, r.n])),
    { grievance: 800, approval: 66, alert: 304, audit_log: 1 });
  assert.ok(rows[0].xid && rows.every((r) => r.xid === rows[0].xid), 'Expected one atomic CSV import');
  const { rows: [ledger] } = await db.query(`SELECT
    (SELECT count(*)::int FROM nyayaflow_grievances) AS cases,
    (SELECT count(DISTINCT g.ticket_id)::int FROM nyayaflow_grievances g JOIN nyayaflow_records r
       ON r.record_id=g.ticket_id AND r.record_type='grievance' AND r.payload=g.payload
       WHERE g.embedding IS NULL) AS matching_cases,
    (SELECT count(*)::int FROM nyayaflow_approval_requests) AS approvals,
    (SELECT count(DISTINCT a.grievance_id)::int FROM nyayaflow_approval_requests a JOIN nyayaflow_records r
       ON r.record_id=a.approval_id AND r.record_type='approval' AND r.payload=a.payload
       WHERE a.status='PENDING' AND a.consumed_at IS NULL) AS matching_approvals`);
  assert.deepEqual(ledger, { cases: 800, matching_cases: 800, approvals: 66, matching_approvals: 66 });
  return rows[0].xid;
}

async function checkSeedView(server, token, ids) {
  const cases = await listCases(server, token, 800);
  assert.deepEqual(cases.map((g) => g.id).sort(), ids);
  for (const g of cases) {
    assert.ok(g.case_version === 1 && g.workflow.version === 1 && !g.workflow.tasks.length &&
      !g.incident_id && !g.copilot_draft && !g.spans.length && !g.expected_pipeline.length,
      `${server.name}: unexpected workflow or agent activity for ${g.id}`);
  }
  const open = cases.filter((g) => g.status !== 'RESOLVED');
  const review = open.filter((g) => g.status === 'PENDING_HUMAN_REVIEW');
  assert.equal(open.length, 304);
  assert.equal(review.length, 66);
  const get = (path) => server.api(path, undefined, token);
  const [alerts, approvals, audit, outbox] = await Promise.all(['alerts', 'approvals', 'audit-logs', 'outbox'].map(get));
  assert.deepEqual(alerts.items.map((a) => a.grievance_id).sort(), open.map((g) => g.id).sort());
  assert.deepEqual(approvals.items.map((a) => [a.grievance_id, a.approval_id]).sort(),
    review.map((g) => [g.id, g.workflow.approvalId]).sort());
  assert.equal(audit.total, 1);
  assert.equal(audit.items[0].operation, 'seed_grievances_from_dataset');
  assert.equal(outbox.total, 0);
}

async function seedSmoke(url) {
  await sql.query('CREATE DATABASE smoke_demo');
  const demoUrl = new URL(url);
  demoUrl.pathname = '/smoke_demo';
  const db = new pg.Client({ connectionString: demoUrl.href, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    const appEnv = productionEnv(demoUrl.href);
    const { api } = await startServer({ ...appEnv, PORT: String(await freePort()) });
    const { token } = await api('auth/login', { email: appEnv.NYAYAFLOW_ADMIN_EMAIL, password: appEnv.NYAYAFLOW_ADMIN_PASSCODE });
    assert.equal((await api('grievances', undefined, token)).total, 0);
    await api('admin/demo/clock', { advance_hours: 1 }, token, 403);
    await api('demo/scenario/s3', {}, token, 403);
    await api('admin/notifications/manual-alert', {}, token, 403);
    assert.equal((await db.query('SELECT 1 FROM nyayaflow_records')).rowCount, 0);
    const lease = `SELECT holder_id FROM nyayaflow_leases WHERE lease_key='initial_seed'`;
    assert.equal((await db.query(lease)).rowCount, 0);
    await stopChildren();
    console.log('PASS: production defaults leave the database empty, demo clock and manual test alerts disabled');

    const start = async (name) => startServer({ ...appEnv, PORT: String(await freePort()),
      RAILWAY_REPLICA_ID: name, NYAYAFLOW_SEED_DEMO: 'true' });
    // Block the winner's ledger insert until the other primary has seen the
    // empty database and lost the lease. No scheduler timing or sleeps needed.
    await db.query('BEGIN');
    await db.query('LOCK TABLE nyayaflow_grievances IN SHARE MODE');
    const starts = ['seed-A', 'seed-B'].map(start);
    const peer = await Promise.race(starts);
    const { rows: [holder] } = await db.query(`${lease} AND expires_at > clock_timestamp()`);
    assert.ok(holder, 'Expected a live initial_seed lease');
    assert.notEqual(holder.holder_id, `${peer.name}:${peer.pid}`);
    assert.equal((await peer.api('grievances', undefined, token)).total, 0);
    await db.query('COMMIT');
    const owner = (await Promise.all(starts)).find((s) => s.pid !== peer.pid);
    assert.equal(holder.holder_id, `${owner.name}:${owner.pid}`);
    const { loadSeedDatasetsFromDisk } = await import('../../Backend/src/db/csvParser.ts');
    const ids = loadSeedDatasetsFromDisk(work).history.map((r) => r.grievance_id).sort();
    await checkSeedView(peer, token, ids);
    await checkSeedView(owner, token, ids);
    const seedXid = await checkSeedStorage(db);
    await stopChildren();

    // Restart with an expired lease so it cannot hide an accidental second import.
    await db.query(`UPDATE nyayaflow_leases SET expires_at=now()-interval '1 second' WHERE lease_key='initial_seed'`);
    const restarted = await start('seed-restart');
    assert.equal((await restarted.api('health')).active_grievances, 800);
    await checkSeedView(restarted, token, ids);
    assert.equal(await checkSeedStorage(db), seedXid);
    assert.deepEqual((await db.query(lease)).rows, [holder]);
    console.log('PASS: concurrent demo startup, one lease, 800 CSV cases, 66 approvals, 304 alerts, one audit, no outbox or reseed');
  } finally {
    await db.end();
    await stopChildren();
  }
}

async function smoke(url) {
  const appEnv = { ...productionEnv(url), PORT: String(await freePort()) };
  const { api } = await startServer(appEnv);
  await checkSchema();
  const { token } = await api('auth/register', account, undefined, 201);
  const admin = await api('auth/login', { email: appEnv.NYAYAFLOW_ADMIN_EMAIL, password: appEnv.NYAYAFLOW_ADMIN_PASSCODE });
  const key = randomUUID();
  const { id } = await api('grievances', report, token, 201, key);
  assert.ok(id);
  assert.equal((await storedCase(id)).case_version, 1);
  await activateV2(api, admin.token, id);
  await stopChildren();
  await startServer(appEnv);
  const login = await api('auth/login', account);
  const replay = await api('grievances', report, login.token, 200, key);
  assert.equal(replay.id, id);
  assert.equal(replay.department_id, 'D021');
  assert.equal(replay.workflow.version, 2);
  assert.equal((await api('grievances', undefined, login.token)).total, 1);
  await api('grievances', { ...report, locality: 'Elsewhere' }, login.token, 409, key);
  const original = await storedCase(id);
  assert.equal(original.workflow.version, 2);
  assert.equal(original.case_version, replay.case_version);
  // Also exercise the unique index independently of the server's in-memory replay map.
  await assert.rejects(sql.query(`INSERT INTO nyayaflow_records (record_id, record_type, payload)
    SELECT 'duplicate', record_type, payload FROM nyayaflow_records WHERE record_id = $1`, [id]),
    { code: '23505', constraint: 'nyayaflow_submission_key' });
  console.log(`PASS: production bootstrap, ${id}, V2 activation, restart, login, replay and key conflict`);
  await stopChildren();
  await raceWriters(appEnv, original);
  const restarted = await startServer(appEnv);
  await api(`grievances/${id}/workflow/answers`, {
    version: original.case_version, answers: { landmark: 'Stale' },
  }, login.token, 409);
  const current = await storedCase(id);
  assert.equal(current.case_version, original.case_version + 1);
  console.log('PASS: stale workflow update returned HTTP 409 after restart');
  await snapshotSmoke(appEnv, [{ ...restarted, token: login.token }], current);
}

function caseState(g) {
  return { id: g.id, version: g.case_version, status: g.status, department: g.department_id, policy: g.workflow.version,
    answers: g.workflow.answers, missing: g.workflow.missing, tasks: g.workflow.tasks.map((t) => t.title) };
}

async function replicaSmoke(url) {
  const appEnv = { ...productionEnv(url), REDIS_URL: await startRedis() };
  const replicas = [];
  for (const name of ['replica-A', 'replica-B']) {
    const app = await startServer({ ...appEnv, PORT: String(await freePort()), RAILWAY_REPLICA_ID: name });
    const health = await app.api('/healthz');
    assert.equal(health.pid, app.pid);
    assert.equal(health.workers, 1);
    assert.equal(health.redis, 'connected');
    assert.equal(health.postgres, 'pool_ready');
    replicas.push(app);
  }
  const [a, b] = replicas;
  assert.notEqual(a.pid, b.pid);
  await checkSchema();
  const channel = 'nyayaflow:state_mutated';
  assert.deepEqual(await redis.pubsub('NUMSUB', channel), [channel, 2]);
  const registered = await a.api('auth/register', account, undefined, 201);
  const login = await b.api('auth/login', account);
  assert.equal(login.user.user_id, registered.user.user_id);
  // The two requests went through different workers and the same Redis rate limit.
  assert.equal(await redis.zcard(`rl:api:${host}`), 2);
  a.token = login.token;
  b.token = registered.token;
  for (const { api, token } of replicas) {
    assert.equal((await api('auth/me', undefined, token)).user.user_id, registered.user.user_id);
    assert.equal((await api('grievances', undefined, token)).total, 0);
  }
  console.log(`PASS: two single-worker replicas (${a.pid}, ${b.pid}), two Redis subscribers, shared rate limit and cross-login`);

  const key = randomUUID();
  const filings = await Promise.all(replicas.map(({ request, token }) => request('grievances', report, token, key)));
  const created = filings.filter((r) => r.status === 201);
  assert.equal(created.length, 1, `Expected one create, got HTTP ${filings.map((r) => r.status)}`);
  const { id } = created[0].result;
  const other = filings.find((r) => r.status !== 201);
  if (other.status === 409) assert.equal(other.result.rule_id, 'RULE_IDEMPOTENCY_IN_FLIGHT');
  else {
    assert.equal(other.status, 200);
    assert.deepEqual(caseState(other.result), caseState(created[0].result));
  }
  const filed = await storedCase(id);
  assert.equal(filed.case_version, 1);
  assert.deepEqual(caseState(created[0].result), caseState(filed));
  assert.equal(await redis.get('nyayaflow:ticket_seq'), '1');
  assert.equal(await redis.hget(`ticket:${id}`, 'id'), id);
  assert.ok(await redis.ttl(`idem:${filed.submission_key}`) > 0);

  // Record all stale responses, including those preceding a successful detail read.
  // No polling or retries: every first response must match the committed state.
  const mismatches = [];
  function compare(label, actual, expected) {
    if (!isDeepStrictEqual(actual, expected)) {
      mismatches.push(`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
  }
  async function checkBoth(expected, stage) {
    const state = caseState(expected);
    for (const { api, token, name } of replicas) {
      // Replay before any GET that could hydrate stale local state from PostgreSQL.
      const replay = await api('grievances', report, token, 200, key);
      const list = await api('grievances', undefined, token);
      const detail = await api(`grievances/${id}`, undefined, token);
      const label = `${name} ${stage}`;
      compare(`${label} replay`, caseState(replay), state);
      compare(`${label} list`, { total: list.total, items: list.items.map(caseState) }, { total: 1, items: [state] });
      compare(`${label} detail`, caseState(detail.grievance), state);
      const conflict = await api('grievances', { ...report, locality: 'Elsewhere' }, token, 409, key);
      assert.notEqual(conflict.rule_id, 'RULE_IDEMPOTENCY_IN_FLIGHT');
    }
  }
  await checkBoth(filed, 'after filing');
  console.log(`PASS: same-key filing HTTP ${filings.map((r) => r.status)}, one ${id}, Redis ticket and idempotency TTL`);

  const admin = await b.api('auth/login', { email: appEnv.NYAYAFLOW_ADMIN_EMAIL, password: appEnv.NYAYAFLOW_ADMIN_PASSCODE });
  const titles = ['Inspect station road', 'Inspect bus stop'];
  const writes = await Promise.all(replicas.map(({ request }, i) => request(`grievances/${id}/workflow/add`,
    { version: filed.case_version, department: filed.department_id, title: titles[i] }, admin.token)));
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409], 'Expected one winner and one version conflict');
  const winner = writes.findIndex((r) => r.status === 200);
  const updated = await storedCase(id);
  assert.equal(updated.case_version, filed.case_version + 1);
  assert.deepEqual(updated.workflow.tasks.map((t) => t.title), [titles[winner]]);
  assert.deepEqual(caseState(writes[winner].result), caseState(updated));
  await checkBoth(updated, 'after concurrent writes');
  console.log(`PASS: same-version update HTTP ${writes.map((r) => r.status)}, PostgreSQL holds only ${replicas[winner].name}'s v${updated.case_version}`);

  const relogin = await a.api('auth/login', account);
  assert.equal(relogin.user.user_id, registered.user.user_id);
  b.token = relogin.token;
  const digest = await activateV2(a.api, admin.token, id);
  const migrated = await storedCase(id);
  assert.equal(migrated.department_id, 'D021');
  assert.equal(migrated.workflow.version, 2);
  assert.deepEqual(migrated.workflow.missing, ['landmark']);
  await checkBoth(migrated, 'after activation');
  const active = await b.api('admin/policy', undefined, admin.token);
  compare('replica-B active policy', [active.version, active.digest], [2, digest]);
  const answer = await a.api(`grievances/${id}/workflow/answers`,
    { version: migrated.case_version, answers: { landmark: 'Station' } }, a.token);
  const answered = await storedCase(id);
  assert.equal(answered.case_version, migrated.case_version + 1);
  assert.equal(answered.workflow.answers.landmark, 'Station');
  assert.deepEqual(answered.workflow.missing, []);
  assert.deepEqual(caseState(answer), caseState(answered));
  await checkBoth(answered, 'after citizen answer');
  assert.deepEqual(caseState(await storedCase(id)), caseState(answered));
  if (mismatches.length) assert.fail(mismatches.join('\n'));
  console.log(`PASS: both replicas list, read and replay each revision through V2 activation and citizen answer v${answered.case_version}`);
  await snapshotSmoke(appEnv, replicas, answered);
}

async function cleanup() {
  if (fs.existsSync(pidFile)) control('-m', 'fast', 'stop');
  // Detach the dependency link explicitly before deleting any temporary files.
  const link = join(work, 'node_modules');
  if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
  // On Windows a stopped child can retain file handles briefly. Use the
  // asynchronous remover so retries also cover individual files in the tree.
  await fs.promises.rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}

try {
  prepareServer();
  const url = await startPostgres();
  interrupted.signal.throwIfAborted();
  await checkMigrations();
  await seedSmoke(url);
  if (redisBin) await replicaSmoke(url);
  else await smoke(url);
} finally {
  try {
    redis?.disconnect();
    await Promise.all([stopChildren(), repository?.close(), sql?.end()]);
  } finally {
    await cleanup();
  }
}
