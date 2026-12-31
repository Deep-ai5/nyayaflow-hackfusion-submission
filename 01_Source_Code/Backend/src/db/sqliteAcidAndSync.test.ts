import assert from 'node:assert/strict';
import cluster from 'node:cluster';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type {
  ApprovalRequest,
  AssistantConversation,
  CategoryMaster,
  CitizenFeedback,
  Grievance,
} from '../../../Other_Files/shared/types.ts';
import {
  attachPrimaryIpcRelay,
  broadcastClusterSync,
  onClusterSync,
  sendSqliteTxRequest,
  type ClusterSqliteTxPayload,
  type ClusterSyncKind,
} from '../cache/clusterIpc.ts';
import { NyayaFlowPersistence } from './persistence.ts';

function makeTempSqliteFixture(prefix: string): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(process.cwd(), `.tmp-${prefix}-`));
  return { dir, dbPath: path.join(dir, 'nyayaflow.sqlite') };
}

function cleanupTempSqliteFixture(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // Ignore cleanup errors on Windows
  }
}

function makeGrievance(id: string, caseVersion: number, status = 'IN_PROGRESS'): Grievance {
  return {
    id,
    trace_id: `TRC-${id}-v${caseVersion}`,
    case_version: caseVersion,
    citizen_session_id: 'CIT-ACID-1',
    citizen_name_masked: 'A***',
    citizen_contact_masked: '99******11',
    original_text: 'Drainage overflow near school gate',
    normalized_english_query: 'Drainage overflow near school gate',
    ai_summary: 'Drainage overflow near school gate',
    language: 'en',
    category_id: 'C003',
    category_name: 'Water and Drainage',
    subcategory_name: 'Drainage Overflow',
    department_id: 'D002',
    department_name: 'Municipal Sanitation',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    landmark: 'Main Gate',
    urgency: 'High',
    sentiment: 'Distressed',
    confidence: 0.94,
    priority_score: 72,
    priority_band: 'P2',
    priority_breakdown: {
      severity_score: 30,
      urgency_score: 22,
      population_score: 20,
      total_score: 72,
      band: 'P2',
      distinct_citizens: 1,
      hazard_cues: [],
      floor_applied: false,
      reasons: ['Test'],
    },
    status: status as Grievance['status'],
    policy_decision: 'ALLOW',
    policy_rule_id: 'RULE_TEST',
    sensitive: false,
    identity_hiding: false,
    ai_auto_closed: false,
    resolution_actor: null,
    resolution_notes: null,
    copilot_draft: null,
    incident_id: null,
    submitted_at: '2026-12-30T00:00:00.000Z',
    due_at: '2027-01-02T00:00:00.000Z',
    spans: [],
  };
}

function makeApproval(
  approvalId: string,
  grievanceId: string,
  status: ApprovalRequest['status']
): ApprovalRequest {
  return {
    approval_id: approvalId,
    grievance_id: grievanceId,
    proposed_action: 'RESOLVE_SENSITIVE_GRIEVANCE',
    action_payload: { notes: 'Approved' },
    payload_hash: 'hash-acid',
    case_version: 1,
    policy_version: 1,
    rule_id: 'RULE_TEST',
    status,
    approver_id: status === 'PENDING' ? null : 'OFF-1',
    approver_role: status === 'PENDING' ? null : 'SUPERVISOR',
    created_at: '2026-12-30T00:00:00.000Z',
    expires_at: '2027-01-05T00:00:00.000Z',
    consumed_at: status === 'PENDING' ? null : '2026-12-30T01:00:00.000Z',
  };
}

test('SQLite enforces monotonic case_version, terminal approval fencing, and never swallows write errors', async (t) => {
  const { dir, dbPath } = makeTempSqliteFixture('acid');

  const db = new NyayaFlowPersistence({
    forceMode: 'sqlite',
    sqlitePath: dbPath,
    env: {
      NYAYAFLOW_SQLITE_SYNC: 'FULL',
      NYAYAFLOW_SQLITE_SYNC_SUPABASE: 'true',
      SUPABASE_URL: 'http://127.0.0.1:9',
      SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    },
  });
  const sql = new DatabaseSync(dbPath);
  t.after(() => {
    sql.close();
    db.close();
    cleanupTempSqliteFixture(dir);
  });

  // Verify NYAYAFLOW_SQLITE_SYNC=FULL -> synchronous = 2
  const syncPragma = sql.prepare('PRAGMA synchronous').all() as Array<{ synchronous: number }>;
  assert.equal(syncPragma[0]?.synchronous, 2);

  // Persist grievance at version 3 and terminal approvals
  db.persistGrievance(makeGrievance('GRV-FENCE-1', 3, 'RESOLVED'));
  db.persistApproval(makeApproval('APR-APPROVED', 'GRV-FENCE-1', 'APPROVED'));
  db.persistApproval(makeApproval('APR-REJECTED', 'GRV-FENCE-1', 'REJECTED'));
  db.persistApproval(makeApproval('APR-CONSUMED', 'GRV-FENCE-1', 'CONSUMED'));

  // Clear outbox to assert blocked stale writes do NOT enqueue sync outbox entries
  sql.exec('DELETE FROM nyayaflow_sync_outbox');

  // Attempt stale grievance overwrite (v2 < v3) and terminal approval reverts to PENDING
  db.persistGrievance(makeGrievance('GRV-FENCE-1', 2, 'OPEN'));
  db.persistApproval(makeApproval('APR-APPROVED', 'GRV-FENCE-1', 'PENDING'));
  db.persistApproval(makeApproval('APR-REJECTED', 'GRV-FENCE-1', 'PENDING'));
  db.persistApproval(makeApproval('APR-CONSUMED', 'GRV-FENCE-1', 'PENDING'));

  const outboxAfterBlocked = sql
    .prepare('SELECT COUNT(*) AS cnt FROM nyayaflow_sync_outbox')
    .all() as Array<{ cnt: number }>;
  assert.equal(outboxAfterBlocked[0].cnt, 0);

  const hydratedAfterBlocked = await db.loadAll();
  const grv = hydratedAfterBlocked.grievances.find((g) => g.id === 'GRV-FENCE-1');
  assert.equal(grv?.case_version, 3);
  assert.equal(grv?.status, 'RESOLVED');
  assert.equal(hydratedAfterBlocked.approvals.find((a) => a.approval_id === 'APR-APPROVED')?.status, 'APPROVED');
  assert.equal(hydratedAfterBlocked.approvals.find((a) => a.approval_id === 'APR-REJECTED')?.status, 'REJECTED');
  assert.equal(hydratedAfterBlocked.approvals.find((a) => a.approval_id === 'APR-CONSUMED')?.status, 'CONSUMED');

  // Newer grievance version (v4 > v3) MUST apply and enqueue to outbox
  db.persistGrievance(makeGrievance('GRV-FENCE-1', 4, 'REOPENED_DISPUTE'));
  const hydratedAfterNew = await db.loadAll();
  assert.equal(hydratedAfterNew.grievances[0].case_version, 4);
  assert.equal(hydratedAfterNew.grievances[0].status, 'REOPENED_DISPUTE');
  assert.equal(db.getSyncStatus().pending_outbox, 1);

  // Optimistic version check inside runInTransactionAsync throws and skips afterCommit
  let published = false;
  await assert.rejects(
    db.runInTransactionAsync(
      () => {
        db.persistGrievance(makeGrievance('GRV-FENCE-1', 4, 'RESOLVED'));
        db.afterCommit(() => {
          published = true;
        });
      },
      { expectedCase: { id: 'GRV-FENCE-1', version: 3 } }
    ),
    /Concurrent case update; refresh before writing/
  );
  assert.equal(published, false);

  // writeSqliteBatch must never silently swallow SQLite errors and must rollback cleanly
  sql.exec(`CREATE TRIGGER block_batch_err BEFORE INSERT ON nyayaflow_records
    WHEN NEW.record_id = 'GRV-ERR-2'
    BEGIN SELECT RAISE(ABORT, 'forced batch error'); END`);
  assert.throws(
    () =>
      db.writeSqliteBatch([
        {
          record_id: 'GRV-ERR-1',
          record_type: 'grievance',
          payload: makeGrievance('GRV-ERR-1', 1) as unknown as Record<string, unknown>,
          updated_at: '2026-12-30T02:00:00.000Z',
        },
        {
          record_id: 'GRV-ERR-2',
          record_type: 'grievance',
          payload: makeGrievance('GRV-ERR-2', 1) as unknown as Record<string, unknown>,
          updated_at: '2026-12-30T02:00:00.000Z',
        },
      ]),
    /forced batch error/
  );
  sql.exec('DROP TRIGGER block_batch_err');
  assert.equal(await db.fetchRecordById('GRV-ERR-1'), null);
});

test('Durable SQLite job queue commits atomically with domain writes, retries with backoff, and dead-letters', async (t) => {
  const { dir, dbPath } = makeTempSqliteFixture('jobs');

  const db = new NyayaFlowPersistence({
    forceMode: 'sqlite',
    sqlitePath: dbPath,
    baseRetryDelayMs: 15,
    jobConcurrency: 2,
  });
  const sql = new DatabaseSync(dbPath);
  t.after(async () => {
    await db.stopBackgroundWorkers();
    sql.close();
    db.close();
    cleanupTempSqliteFixture(dir);
  });

  // 1. Atomic rollback: failed transaction must NOT persist the enqueued job
  db.persistGrievance(makeGrievance('GRV-JOB-CONFLICT', 2));
  await assert.rejects(
    db.runInTransactionAsync(
      () => {
        db.persistGrievance(makeGrievance('GRV-JOB-CONFLICT', 3));
        db.enqueueJob('SEND_NOTIFICATION', { grievanceId: 'GRV-JOB-CONFLICT' }, { jobId: 'JOB-ABORTED' });
      },
      { expectedCase: { id: 'GRV-JOB-CONFLICT', version: 1 } }
    ),
    /Concurrent case update/
  );
  const abortedRow = sql
    .prepare('SELECT * FROM nyayaflow_jobs WHERE job_id = ?')
    .all('JOB-ABORTED');
  assert.equal(abortedRow.length, 0);

  // 2. Atomic commit: grievance + job commit together
  let successJobId = '';
  let failingJobId = '';
  await db.runInTransactionAsync(() => {
    db.persistGrievance(makeGrievance('GRV-JOB-OK', 1));
    successJobId = db.enqueueJob('SUCCEED_JOB', { ticket: 'GRV-JOB-OK' }, { maxAttempts: 3 });
    failingJobId = db.enqueueJob('ALWAYS_FAIL_JOB', { ticket: 'GRV-JOB-OK' }, { maxAttempts: 2 });
  });

  assert.equal(db.getSyncStatus().pending_jobs, 2);
  assert.equal(db.getStatus().sync_status.pending_jobs, 2);
  assert.equal(db.getMetricsStats().sync_status.pending_jobs, 2);

  const seenPayloads: unknown[] = [];
  let failExecutions = 0;

  const handlers = {
    SUCCEED_JOB: async (payload: Record<string, unknown>) => {
      seenPayloads.push(payload);
    },
    ALWAYS_FAIL_JOB: async () => {
      failExecutions += 1;
      throw new Error('upstream webhook down');
    },
  };

  // Pass 1: SUCCEED_JOB -> DONE, ALWAYS_FAIL_JOB -> PENDING (attempt 1 of 2)
  const claimed1 = await db.processJobsOnce(handlers, 4);
  assert.equal(claimed1, 2);
  assert.deepEqual(seenPayloads, [{ ticket: 'GRV-JOB-OK' }]);

  const successRow = sql
    .prepare('SELECT status, attempts, last_error FROM nyayaflow_jobs WHERE job_id = ?')
    .all(successJobId)[0] as { status: string; attempts: number; last_error: string | null };
  assert.equal(successRow.status, 'DONE');
  assert.equal(successRow.attempts, 1);
  assert.equal(successRow.last_error, null);

  const retryRow = sql
    .prepare('SELECT status, attempts, last_error FROM nyayaflow_jobs WHERE job_id = ?')
    .all(failingJobId)[0] as { status: string; attempts: number; last_error: string | null };
  assert.equal(retryRow.status, 'PENDING');
  assert.equal(retryRow.attempts, 1);
  assert.match(retryRow.last_error ?? '', /upstream webhook down/);

  // Wait briefly for short test backoff (15ms + jitter <= 30ms), then pump attempt 2 -> DEAD_LETTER
  await new Promise((r) => setTimeout(r, 45));
  const claimed2 = await db.processJobsOnce(handlers, 4);
  assert.equal(claimed2, 1);
  assert.equal(failExecutions, 2);

  const deadRow = sql
    .prepare('SELECT status, attempts, last_error FROM nyayaflow_jobs WHERE job_id = ?')
    .all(failingJobId)[0] as { status: string; attempts: number; last_error: string | null };
  assert.equal(deadRow.status, 'DEAD_LETTER');
  assert.equal(deadRow.attempts, 2);
  assert.equal(db.getSyncStatus().pending_jobs, 0);
  assert.equal(db.getSyncStatus().dead_letter_jobs, 1);
});

test('Background Supabase sync drains outbox, handles replaceCategories, retries 503, and preserves concurrent seq updates', async (t) => {
  const { dir, dbPath } = makeTempSqliteFixture('sync');

  const receivedPostBatches: Array<Array<{ record_id: string; record_type: string; payload: Record<string, unknown> }>> = [];
  const receivedDeletes: string[] = [];
  let failNextPost503 = true;
  let holdSecondPost: (() => void) | null = null;
  let secondPostArrivedResolve: (() => void) | null = null;
  const secondPostArrived = new Promise<void>((resolve) => {
    secondPostArrivedResolve = resolve;
  });
  let postNumber = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'DELETE') {
        receivedDeletes.push(req.url || '');
        res.writeHead(204);
        res.end();
        return;
      }

      postNumber += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Array<{
        record_id: string;
        record_type: string;
        payload: Record<string, unknown>;
      }>;

      if (failNextPost503) {
        failNextPost503 = false;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'supabase temporarily unavailable' }));
        return;
      }

      if (postNumber === 3 && body.some((r) => r.record_id === 'GRV-RACE-1')) {
        // Hold this HTTP response open so we can perform a concurrent SQLite write mid-flight!
        holdSecondPost = () => {
          receivedPostBatches.push(body);
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end('');
        };
        secondPostArrivedResolve?.();
        return;
      }

      receivedPostBatches.push(body);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end('');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;

  // Omit forceMode so we verify automatic SQLite + background Supabase sync when SUPABASE_URL is set without DATABASE_URL
  const db = new NyayaFlowPersistence({
    sqlitePath: dbPath,
    syncBatchSize: 100,
    baseRetryDelayMs: 15,
    env: {
      NODE_ENV: 'development',
      SUPABASE_URL: `http://127.0.0.1:${port}`,
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
      NYAYAFLOW_SQLITE_PRIMARY: 'true',
      NYAYAFLOW_PERSISTENCE: 'hybrid',
    },
  });
  t.after(async () => {
    await db.stopBackgroundWorkers();
    db.close();
    cleanupTempSqliteFixture(dir);
  });

  assert.equal(db.mode, 'sqlite');
  assert.equal(db.isSharedDbEnabled, false);
  assert.equal(db.isBackgroundSyncEnabled, true);
  assert.equal(db.getStatus().sqlite_active, true);
  assert.equal(db.getStatus().supabase_configured, true);

  // Persist a grievance, citizen_feedback, and assistant_conversation
  const feedback: CitizenFeedback = {
    feedback_id: 'FB-1',
    grievance_id: 'GRV-SYNC-1',
    citizen_id: 'CIT-1',
    rating: 5,
    resolution_status: 'completely_resolved',
    feedback_category: 'completely_resolved',
    comments: 'Resolved fast',
    request_further_attention: false,
    created_at: '2026-12-30T03:00:00.000Z',
  };
  const conv: AssistantConversation = {
    conversation_id: 'CONV-1',
    citizen_id: 'CIT-1',
    language: 'en',
    messages: [],
    created_at: '2026-12-30T03:00:00.000Z',
    updated_at: '2026-12-30T03:00:00.000Z',
  };
  await db.runInTransactionAsync(() => {
    db.persistGrievance(makeGrievance('GRV-SYNC-1', 1));
    db.persistFeedback(feedback);
    db.persistAssistantConversation(conv);
  });

  assert.equal(db.getSyncStatus().pending_outbox, 3);

  // 1. First flush hits 503 -> must NOT delete outbox rows and must record backoff error
  const failRes = await db.flushSupabaseSync(5);
  assert.equal(failRes.synced, 0);
  assert.equal(failRes.failed, 3);
  assert.equal(failRes.remaining, 3);
  assert.match(failRes.lastError ?? '', /503/);
  assert.equal(db.getSyncStatus().consecutive_failures, 1);

  // 2. Wait for short backoff and flush again -> succeeds
  await new Promise((r) => setTimeout(r, 45));
  const okRes = await db.flushSupabaseSync(5);
  assert.equal(okRes.synced, 3);
  assert.equal(okRes.failed, 0);
  assert.equal(okRes.remaining, 0);
  assert.equal(db.getSyncStatus().consecutive_failures, 0);
  assert.equal(db.getSyncStatus().total_synced, 3);

  // 3. Test race-free seq deletion during concurrent update
  db.persistGrievance(makeGrievance('GRV-RACE-1', 1, 'OPEN'));
  const inflightFlush = db.flushSupabaseSync(1);
  await secondPostArrived;

  // Concurrent write advances seq while the first POST is still in-flight!
  db.persistGrievance(makeGrievance('GRV-RACE-1', 2, 'IN_PROGRESS'));

  // Complete the first POST (version 1)
  holdSecondPost!();
  await inflightFlush;

  // Version 2 MUST still be pending in outbox (seq > acked seq)!
  assert.equal(db.getSyncStatus().pending_outbox, 1);
  const secondFlush = await db.flushSupabaseSync(5);
  assert.equal(secondFlush.synced, 1);
  assert.equal(secondFlush.remaining, 0);
  const lastUploadedRace = receivedPostBatches.at(-1)?.find((r) => r.record_id === 'GRV-RACE-1');
  assert.equal((lastUploadedRace?.payload as { case_version?: number }).case_version, 2);

  // 4. Test replaceCategories outbox draining
  const cat: CategoryMaster = {
    category_id: 'C001',
    category: 'Roads',
    subcategory: 'Potholes',
    responsible_department_id: 'D001',
    responsible_department: 'PWD',
    default_assignee: 'AE Roads',
    default_priority: 'MEDIUM',
    sla_days: 3,
    sensitive: false,
    identity_hiding: false,
    auto_resolution_allowed: true,
    policy_version: 2,
    policy_note: 'Test',
  };
  db.replaceCategories([cat]);
  const catFlush = await db.flushSupabaseSync(5);
  assert.equal(catFlush.remaining, 0);
  assert.ok(receivedDeletes.some((u) => u.includes('record_type=eq.category_master')));
  assert.ok(receivedPostBatches.at(-1)?.some((r) => r.record_id === 'CAT:C001'));
});

test('Request-Response Primary SQLite IPC coordinator serializes worker transactions and propagates conflicts', async (t) => {
  const { dir, dbPath } = makeTempSqliteFixture('ipc');

  const primaryDb = new NyayaFlowPersistence({
    forceMode: 'sqlite',
    sqlitePath: dbPath,
  });
  t.after(() => {
    primaryDb.close();
    cleanupTempSqliteFixture(dir);
  });

  // Seed initial record in Primary
  primaryDb.persistGrievance(makeGrievance('GRV-IPC-1', 1, 'OPEN'));

  // Simulate Node cluster Primary <-> Worker IPC channel
  const primaryBus = new EventEmitter() as EventEmitter & {
    isPrimary: boolean;
    workers: Record<number, unknown>;
  };
  primaryBus.isPrimary = true;
  const fakeWorker = new EventEmitter() as unknown as NonNullable<typeof cluster.worker> & {
    id: number;
    isDead: () => boolean;
    send: (msg: unknown) => boolean;
  };
  fakeWorker.id = 1;
  fakeWorker.isDead = () => false;
  primaryBus.workers = { 1: fakeWorker };

  attachPrimaryIpcRelay(primaryBus as unknown as typeof cluster, {
    onSqliteTx: (tx: ClusterSqliteTxPayload) => {
      try {
        const txCount = primaryDb.commitSqliteTx(tx);
        return { ok: true, txCount };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  });

  // Wire worker process.send -> primaryBus 'message', and fakeWorker.send -> process 'message'
  const origIsWorkerDesc = Object.getOwnPropertyDescriptor(cluster, 'isWorker');
  const origWorkerDesc = Object.getOwnPropertyDescriptor(cluster, 'worker');
  const origSend = process.send;
  Object.defineProperty(cluster, 'isWorker', { value: true, configurable: true, writable: true });
  Object.defineProperty(cluster, 'worker', { value: fakeWorker, configurable: true, writable: true });
  fakeWorker.send = (msg: unknown) => {
    process.emit('message' as never, msg as never);
    return true;
  };
  process.send = ((msg: unknown) => {
    primaryBus.emit('message', fakeWorker, msg);
    return true;
  }) as typeof process.send;
  t.after(() => {
    if (origIsWorkerDesc) Object.defineProperty(cluster, 'isWorker', origIsWorkerDesc);
    if (origWorkerDesc) Object.defineProperty(cluster, 'worker', origWorkerDesc);
    else delete (cluster as { worker?: unknown }).worker;
    if (origSend) process.send = origSend;
    else delete process.send;
  });

  // Verify expanded ClusterSyncKind broadcasts
  const seenKinds: ClusterSyncKind[] = [];
  const unsub = onClusterSync((kind) => seenKinds.push(kind));
  t.after(unsub);
  broadcastClusterSync('feedback', { feedback_id: 'FB-1' });
  broadcastClusterSync('demo_clock', { offsetHours: 12 });
  broadcastClusterSync('webhook_bridge', { enabled: false });
  assert.equal(seenKinds.length, 0);

  // Worker 1 sends a valid v1 -> v2 transaction via sendSqliteTxRequest
  const ack = await sendSqliteTxRequest({
    rows: [
      {
        record_id: 'GRV-IPC-1',
        record_type: 'grievance',
        payload_json: JSON.stringify(makeGrievance('GRV-IPC-1', 2, 'IN_PROGRESS')),
        updated_at: '2026-12-30T04:00:00.000Z',
      },
    ],
    expectedCase: { id: 'GRV-IPC-1', version: 1 },
    jobs: [
      {
        job_id: 'JOB-IPC-1',
        job_type: 'POST_COMMIT_WEBHOOK',
        payload_json: JSON.stringify({ id: 'GRV-IPC-1' }),
        max_attempts: 3,
        next_run_at: '2026-12-30T04:00:00.000Z',
        created_at: '2026-12-30T04:00:00.000Z',
      },
    ],
  });
  assert.equal(ack.ok, true);

  // Stale v1 -> v2 retry from another concurrent request MUST fail with conflict error!
  const conflict = await sendSqliteTxRequest({
    rows: [
      {
        record_id: 'GRV-IPC-1',
        record_type: 'grievance',
        payload_json: JSON.stringify(makeGrievance('GRV-IPC-1', 2, 'RESOLVED')),
        updated_at: '2026-12-30T04:01:00.000Z',
      },
    ],
    expectedCase: { id: 'GRV-IPC-1', version: 1 },
  });
  assert.equal(conflict.ok, false);
  assert.match(conflict.error ?? '', /Concurrent case update; refresh before writing/);

  // Verify Primary persisted v2 and JOB-IPC-1 atomically
  const loaded = await primaryDb.loadAll();
  assert.equal(loaded.grievances[0].case_version, 2);
  assert.equal(primaryDb.getSyncStatus().pending_jobs, 1);
});
