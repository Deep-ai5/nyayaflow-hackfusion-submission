import type { CategoryMaster } from '../../../Other_Files/shared/types.ts';
import type { PersistBatchInputRow } from './pgRepository.ts';

export interface SyncStatusInfo {
  enabled: boolean;
  running: boolean;
  target: 'pg_pool' | 'supabase_rest' | 'none';
  pending_outbox: number;
  pending_jobs: number;
  dead_letter_jobs: number;
  last_sync_at: string | null;
  last_error: string | null;
  total_synced: number;
  consecutive_failures: number;
}

export interface DurableJobRecord {
  job_id: string;
  job_type: string;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'RUNNING' | 'DONE' | 'DEAD_LETTER';
  attempts: number;
  max_attempts: number;
  next_run_at: string;
  locked_until: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export type DurableJobHandler = (
  payload: Record<string, unknown>,
  job: DurableJobRecord
) => Promise<void> | void;

/** A handler with a durable retry schedule can supply its exact next due time. */
export class RetryJobAt extends Error {
  readonly nextRunAt: string;
  readonly deferred: boolean;

  constructor(message: string, nextRunAt: string, options?: { deferred: boolean }) {
    super(message);
    this.nextRunAt = new Date(nextRunAt).toISOString();
    this.deferred = options?.deferred ?? false;
  }
}

export interface SqliteDbHandle {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    run: (...params: unknown[]) => unknown;
    all: (...params: unknown[]) => unknown[];
  };
}

interface OutboxRow {
  seq: number;
  record_id: string;
  record_type: string;
  payload: string;
  updated_at: string;
  op: string;
  attempts: number;
  next_retry_at: string | null;
}

interface JobDbRow {
  job_id: string;
  job_type: string;
  payload: string;
  status: 'PENDING' | 'RUNNING' | 'DONE' | 'DEAD_LETTER';
  attempts: number;
  max_attempts: number;
  next_run_at: string;
  locked_until: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupabaseSyncWorkerOptions {
  getDb: () => SqliteDbHandle | null;
  isSyncEnabled: () => boolean;
  getSupabaseRestConfig: () => { url?: string; serviceRoleKey?: string };
  usePgPool: () => boolean;
  pgCommitBatch?: (
    rows: PersistBatchInputRow[],
    replaceCategories?: CategoryMaster[]
  ) => Promise<number>;
  batchSize?: number;
  syncIntervalMs?: number;
  jobPollIntervalMs?: number;
  jobConcurrency?: number;
  jobLockMs?: number;
  baseRetryDelayMs?: number;
}

export class SupabaseSyncWorker {
  private readonly getDb: () => SqliteDbHandle | null;
  private readonly isSyncEnabledFn: () => boolean;
  private readonly getSupabaseRestConfig: () => { url?: string; serviceRoleKey?: string };
  private readonly usePgPool: () => boolean;
  private readonly pgCommitBatch?: (
    rows: PersistBatchInputRow[],
    replaceCategories?: CategoryMaster[]
  ) => Promise<number>;
  private readonly batchSize: number;
  private readonly syncIntervalMs: number;
  private readonly jobPollIntervalMs: number;
  private readonly jobConcurrency: number;
  private readonly jobLockMs: number;
  private readonly baseRetryDelayMs: number;

  private running = false;
  private syncTimer: NodeJS.Timeout | null = null;
  private jobTimer: NodeJS.Timeout | null = null;
  private drainInflight: Promise<{ synced: number; failed: number; hadMore: boolean; error: string | null }> | null = null;
  private jobPumpInflight: Promise<number> | null = null;
  private readonly activeJobPromises = new Set<Promise<void>>();
  private jobHandlers: Record<string, DurableJobHandler> = {};

  private lastSyncAt: string | null = null;
  private lastError: string | null = null;
  private totalSynced = 0;
  private consecutiveFailures = 0;

  constructor(options: SupabaseSyncWorkerOptions) {
    this.getDb = options.getDb;
    this.isSyncEnabledFn = options.isSyncEnabled;
    this.getSupabaseRestConfig = options.getSupabaseRestConfig;
    this.usePgPool = options.usePgPool;
    this.pgCommitBatch = options.pgCommitBatch;
    this.batchSize = Math.max(1, Math.min(500, options.batchSize ?? 100));
    this.syncIntervalMs = Math.max(50, options.syncIntervalMs ?? 1500);
    this.jobPollIntervalMs = Math.max(50, options.jobPollIntervalMs ?? 500);
    this.jobConcurrency = Math.max(1, Math.min(16, options.jobConcurrency ?? 4));
    this.jobLockMs = Math.max(1000, options.jobLockMs ?? 30_000);
    this.baseRetryDelayMs = Math.max(10, options.baseRetryDelayMs ?? 250);
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getTarget(): 'pg_pool' | 'supabase_rest' | 'none' {
    if (!this.isSyncEnabledFn()) return 'none';
    if (this.usePgPool() && this.pgCommitBatch) return 'pg_pool';
    const { url, serviceRoleKey } = this.getSupabaseRestConfig();
    if (url && serviceRoleKey) return 'supabase_rest';
    return 'none';
  }

  public getSyncStatus(): SyncStatusInfo {
    const db = this.getDb();
    let pendingOutbox = 0;
    let pendingJobs = 0;
    let deadLetterJobs = 0;

    if (db) {
      try {
        const outboxRow = db
          .prepare('SELECT COUNT(*) AS cnt FROM nyayaflow_sync_outbox')
          .all()[0] as { cnt?: number } | undefined;
        pendingOutbox = Number(outboxRow?.cnt ?? 0);

        const jobRows = db
          .prepare('SELECT status, COUNT(*) AS cnt FROM nyayaflow_jobs GROUP BY status')
          .all() as Array<{ status: string; cnt: number }>;
        for (const row of jobRows) {
          if (row.status === 'PENDING' || row.status === 'RUNNING') {
            pendingJobs += Number(row.cnt ?? 0);
          } else if (row.status === 'DEAD_LETTER') {
            deadLetterJobs += Number(row.cnt ?? 0);
          }
        }
      } catch {
        // Ignore when schema is uninitialized or closing
      }
    }

    return {
      enabled: this.isSyncEnabledFn(),
      running: this.running,
      target: this.getTarget(),
      pending_outbox: pendingOutbox,
      pending_jobs: pendingJobs,
      dead_letter_jobs: deadLetterJobs,
      last_sync_at: this.lastSyncAt,
      last_error: this.lastError,
      total_synced: this.totalSynced,
      consecutive_failures: this.consecutiveFailures,
    };
  }

  public start(
    handlers?: Record<string, DurableJobHandler>,
    options?: { runSync?: boolean; runJobs?: boolean }
  ): void {
    if (handlers) {
      this.jobHandlers = { ...this.jobHandlers, ...handlers };
    }
    if (this.running) return;
    this.running = true;

    const runSync = options?.runSync !== false;
    const runJobs = options?.runJobs !== false;

    const scheduleSync = () => {
      if (!this.running) return;
      this.syncTimer = setTimeout(() => {
        void this.drainOnce()
          .catch(() => undefined)
          .finally(() => {
            if (this.running) scheduleSync();
          });
      }, this.syncIntervalMs);
      this.syncTimer.unref();
    };

    const scheduleJobs = () => {
      if (!this.running) return;
      this.jobTimer = setTimeout(() => {
        void this.processJobsOnce()
          .catch(() => undefined)
          .finally(() => {
            if (this.running) scheduleJobs();
          });
      }, this.jobPollIntervalMs);
      this.jobTimer.unref();
    };

    if (runSync) scheduleSync();
    if (runJobs) scheduleJobs();
  }

  public async stop(waitMs = 3000): Promise<void> {
    this.running = false;
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.jobTimer) {
      clearTimeout(this.jobTimer);
      this.jobTimer = null;
    }
    const inflight: Promise<unknown>[] = [];
    if (this.drainInflight) inflight.push(this.drainInflight);
    if (this.jobPumpInflight) inflight.push(this.jobPumpInflight);
    for (const p of this.activeJobPromises) inflight.push(p);

    if (inflight.length > 0) {
      await Promise.race([
        Promise.allSettled(inflight),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, waitMs);
          timer.unref();
        }),
      ]);
    }
  }

  public stopSyncOnly(): void {
    this.running = false;
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.jobTimer) {
      clearTimeout(this.jobTimer);
      this.jobTimer = null;
    }
  }

  private buildSupabaseHeaders(
    serviceRoleKey: string,
    extra?: Record<string, string>
  ): Record<string, string> {
    const isOpaqueSecretKey = serviceRoleKey.startsWith('sb_');
    return {
      apikey: serviceRoleKey,
      ...(!isOpaqueSecretKey ? { Authorization: `Bearer ${serviceRoleKey}` } : {}),
      ...extra,
    };
  }

  private async sendOutboxChunkToRemote(items: OutboxRow[]): Promise<void> {
    const isReplaceCategories = items.length === 1 && items[0].op === 'REPLACE_CATEGORIES';

    if (this.usePgPool() && this.pgCommitBatch) {
      if (isReplaceCategories) {
        const categories = JSON.parse(items[0].payload) as CategoryMaster[];
        await this.pgCommitBatch([], categories);
        return;
      }
      const batchRows: PersistBatchInputRow[] = items.map((item) => ({
        record_id: item.record_id,
        record_type: item.record_type as PersistBatchInputRow['record_type'],
        payload: JSON.parse(item.payload) as Record<string, unknown>,
        updated_at: item.updated_at,
      }));
      await this.pgCommitBatch(batchRows);
      return;
    }

    const { url, serviceRoleKey } = this.getSupabaseRestConfig();
    if (!url || !serviceRoleKey) {
      throw new Error('Supabase REST configuration missing for background sync');
    }

    if (isReplaceCategories) {
      const delResp = await fetch(
        `${url}/rest/v1/nyayaflow_records?record_type=eq.category_master`,
        {
          method: 'DELETE',
          signal: AbortSignal.timeout(6000),
          headers: this.buildSupabaseHeaders(serviceRoleKey, { Prefer: 'return=minimal' }),
        }
      );
      if (!delResp.ok) {
        throw new Error(`Supabase category delete failed (${delResp.status})`);
      }
      const categories = JSON.parse(items[0].payload) as CategoryMaster[];
      if (categories.length === 0) return;
      const nowIso = items[0].updated_at || new Date().toISOString();
      const rows = categories.map((c) => ({
        record_id: `CAT:${c.category_id}`,
        record_type: 'category_master',
        payload: c as unknown as Record<string, unknown>,
        updated_at: nowIso,
      }));
      const postResp = await fetch(
        `${url}/rest/v1/nyayaflow_records?on_conflict=record_id`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(8000),
          headers: this.buildSupabaseHeaders(serviceRoleKey, {
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          }),
          body: JSON.stringify(rows),
        }
      );
      if (!postResp.ok) {
        throw new Error(`Supabase category upsert failed (${postResp.status})`);
      }
      return;
    }

    const rows = items.map((item) => ({
      record_id: item.record_id,
      record_type: item.record_type,
      payload: JSON.parse(item.payload) as Record<string, unknown>,
      updated_at: item.updated_at,
    }));

    const response = await fetch(
      `${url}/rest/v1/nyayaflow_records?on_conflict=record_id`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
        headers: this.buildSupabaseHeaders(serviceRoleKey, {
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        }),
        body: JSON.stringify(rows),
      }
    );

    if (!response.ok) {
      let errDetail = '';
      try {
        errDetail = await response.text();
      } catch {
        // Ignore body read error
      }
      throw new Error(
        `Supabase sync failed (${response.status})${errDetail ? `: ${errDetail.slice(0, 200)}` : ''}`
      );
    }
  }

  public async drainOnce(options?: {
    ignoreBackoff?: boolean;
  }): Promise<{ synced: number; failed: number; hadMore: boolean; error: string | null }> {
    if (this.drainInflight) {
      return await this.drainInflight;
    }

    const run = async (): Promise<{
      synced: number;
      failed: number;
      hadMore: boolean;
      error: string | null;
    }> => {
      const db = this.getDb();
      if (!db || !this.isSyncEnabledFn() || this.getTarget() === 'none') {
        return { synced: 0, failed: 0, hadMore: false, error: null };
      }

      const nowIso = new Date().toISOString();
      const rows = (
        options?.ignoreBackoff
          ? db
              .prepare(
                `SELECT seq, record_id, record_type, payload, updated_at, op, attempts, next_retry_at
                 FROM nyayaflow_sync_outbox
                 ORDER BY seq ASC
                 LIMIT ?`
              )
              .all(this.batchSize)
          : db
              .prepare(
                `SELECT seq, record_id, record_type, payload, updated_at, op, attempts, next_retry_at
                 FROM nyayaflow_sync_outbox
                 WHERE next_retry_at IS NULL OR next_retry_at <= ?
                 ORDER BY seq ASC
                 LIMIT ?`
              )
              .all(nowIso, this.batchSize)
      ) as OutboxRow[];

      if (rows.length === 0) {
        return { synced: 0, failed: 0, hadMore: false, error: null };
      }

      // Preserve strict ordering across REPLACE_CATEGORIES boundaries
      const replaceIdx = rows.findIndex((r) => r.op === 'REPLACE_CATEGORIES');
      const chunk =
        replaceIdx === 0
          ? [rows[0]]
          : replaceIdx > 0
          ? rows.slice(0, replaceIdx)
          : rows;

      try {
        await this.sendOutboxChunkToRemote(chunk);

        // Race-free ACK: only delete if seq has NOT advanced while HTTP/PG request was in flight
        const delStmt = db.prepare(
          'DELETE FROM nyayaflow_sync_outbox WHERE record_id = ? AND seq <= ?'
        );
        let began = false;
        try {
          db.exec('BEGIN IMMEDIATE');
          began = true;
          for (const item of chunk) {
            delStmt.run(item.record_id, item.seq);
          }
          db.exec('COMMIT');
        } catch (err) {
          if (began) {
            try {
              db.exec('ROLLBACK');
            } catch {
              // Ignore rollback failure
            }
          }
          throw err;
        }

        this.lastSyncAt = new Date().toISOString();
        this.lastError = null;
        this.totalSynced += chunk.length;
        this.consecutiveFailures = 0;

        const remainingRow = db
          .prepare('SELECT COUNT(*) AS cnt FROM nyayaflow_sync_outbox')
          .all()[0] as { cnt?: number } | undefined;
        const hadMore = Number(remainingRow?.cnt ?? 0) > 0;
        return { synced: chunk.length, failed: 0, hadMore, error: null };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.lastError = message;
        this.consecutiveFailures += 1;

        const retryStmt = db.prepare(
          `UPDATE nyayaflow_sync_outbox
           SET attempts = ?, next_retry_at = ?, last_error = ?
           WHERE record_id = ? AND seq <= ?`
        );
        let began = false;
        try {
          db.exec('BEGIN IMMEDIATE');
          began = true;
          for (const item of chunk) {
            const nextAttempts = item.attempts + 1;
            const backoffMs =
              Math.min(60_000, this.baseRetryDelayMs * 2 ** Math.min(nextAttempts - 1, 8)) +
              Math.floor(Math.random() * Math.min(150, this.baseRetryDelayMs));
            const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
            retryStmt.run(nextAttempts, nextRetryAt, message.slice(0, 500), item.record_id, item.seq);
          }
          db.exec('COMMIT');
        } catch {
          if (began) {
            try {
              db.exec('ROLLBACK');
            } catch {
              // Ignore rollback failure
            }
          }
        }
        return { synced: 0, failed: chunk.length, hadMore: false, error: message };
      }
    };

    const p = run().finally(() => {
      this.drainInflight = null;
    });
    this.drainInflight = p;
    return await p;
  }

  public async flushSupabaseSync(
    maxBatches = 50,
    options?: { ignoreBackoff?: boolean }
  ): Promise<{ synced: number; failed: number; remaining: number; lastError: string | null }> {
    let totalSynced = 0;
    let totalFailed = 0;
    let lastError: string | null = null;

    for (let i = 0; i < maxBatches; i += 1) {
      const res = await this.drainOnce(options);
      totalSynced += res.synced;
      totalFailed += res.failed;
      if (res.error) {
        lastError = res.error;
        break;
      }
      if (!res.hadMore || res.synced === 0) {
        break;
      }
    }

    const status = this.getSyncStatus();
    return {
      synced: totalSynced,
      failed: totalFailed,
      remaining: status.pending_outbox,
      lastError: lastError ?? status.last_error,
    };
  }

  public claimDueJobs(limit: number): DurableJobRecord[] {
    const db = this.getDb();
    if (!db || limit <= 0) return [];

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const lockUntilIso = new Date(nowMs + this.jobLockMs).toISOString();

    let began = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      began = true;
      const dueRows = db
        .prepare(
          `SELECT job_id, job_type, payload, status, attempts, max_attempts, next_run_at, locked_until, last_error, created_at, updated_at
           FROM nyayaflow_jobs
           WHERE (status = 'PENDING' AND next_run_at <= ?)
              OR (status = 'RUNNING' AND locked_until IS NOT NULL AND locked_until <= ?)
           ORDER BY next_run_at ASC, created_at ASC
           LIMIT ?`
        )
        .all(nowIso, nowIso, limit) as JobDbRow[];

      if (dueRows.length === 0) {
        db.exec('COMMIT');
        return [];
      }

      const claimStmt = db.prepare(
        `UPDATE nyayaflow_jobs
         SET status = 'RUNNING',
             attempts = attempts + 1,
             locked_until = ?,
             updated_at = ?
         WHERE job_id = ?`
      );

      const claimed: DurableJobRecord[] = [];
      for (const row of dueRows) {
        claimStmt.run(lockUntilIso, nowIso, row.job_id);
        let parsedPayload: Record<string, unknown> = {};
        try {
          parsedPayload = JSON.parse(row.payload) as Record<string, unknown>;
        } catch {
          parsedPayload = {};
        }
        claimed.push({
          job_id: row.job_id,
          job_type: row.job_type,
          payload: parsedPayload,
          status: 'RUNNING',
          attempts: row.attempts + 1,
          max_attempts: row.max_attempts,
          next_run_at: row.next_run_at,
          locked_until: lockUntilIso,
          last_error: row.last_error,
          created_at: row.created_at,
          updated_at: nowIso,
        });
      }
      db.exec('COMMIT');
      return claimed;
    } catch (err) {
      if (began) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      throw err;
    }
  }

  private completeJobSuccess(job: DurableJobRecord): void {
    const db = this.getDb();
    if (!db) return;
    const nowIso = new Date().toISOString();
    let began = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      began = true;
      db.prepare(
        `UPDATE nyayaflow_jobs
         SET status = 'DONE',
             locked_until = NULL,
             last_error = NULL,
             updated_at = ?
         WHERE job_id = ? AND status = 'RUNNING' AND locked_until = ?`
      ).run(nowIso, job.job_id, job.locked_until);
      db.exec('COMMIT');
    } catch {
      if (began) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
    }
  }

  private completeJobFailure(job: DurableJobRecord, err: unknown): void {
    const db = this.getDb();
    if (!db) return;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const errorMsg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    const schedule = err instanceof RetryJobAt ? err : undefined;
    // An early claim (e.g. recovery after a crash between writes) didn't send.
    const attempts = schedule?.deferred ? job.attempts - 1 : job.attempts;
    const deadLetter = attempts >= job.max_attempts;

    let began = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      began = true;
      if (deadLetter) {
        db.prepare(
          `UPDATE nyayaflow_jobs
           SET status = 'DEAD_LETTER',
               locked_until = NULL,
               last_error = ?,
               updated_at = ?
           WHERE job_id = ? AND status = 'RUNNING' AND locked_until = ?`
        ).run(errorMsg, nowIso, job.job_id, job.locked_until);
      } else {
        const delayMs =
          Math.min(60_000, this.baseRetryDelayMs * 2 ** Math.max(0, job.attempts - 1)) +
          Math.floor(Math.random() * Math.min(100, this.baseRetryDelayMs));
        const nextRunAt = schedule?.nextRunAt ?? new Date(nowMs + delayMs).toISOString();
        db.prepare(
          `UPDATE nyayaflow_jobs
           SET status = 'PENDING',
               attempts = ?,
               next_run_at = ?,
               locked_until = NULL,
               last_error = ?,
               updated_at = ?
           WHERE job_id = ? AND status = 'RUNNING' AND locked_until = ?`
        ).run(attempts, nextRunAt, errorMsg, nowIso, job.job_id, job.locked_until);
      }
      db.exec('COMMIT');
    } catch {
      if (began) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
    }
  }

  public async processJobsOnce(
    overrideHandlers?: Record<string, DurableJobHandler>,
    maxJobs?: number
  ): Promise<number> {
    if (this.jobPumpInflight) {
      return await this.jobPumpInflight;
    }

    const run = async (): Promise<number> => {
      const availableSlots = Math.max(0, this.jobConcurrency - this.activeJobPromises.size);
      const limit = Math.min(maxJobs ?? this.jobConcurrency, availableSlots);
      if (limit <= 0) return 0;

      const claimed = this.claimDueJobs(limit);
      if (claimed.length === 0) return 0;

      const handlers = overrideHandlers ? { ...this.jobHandlers, ...overrideHandlers } : this.jobHandlers;
      const batchPromises: Promise<void>[] = [];

      for (const job of claimed) {
        const jobPromise = (async () => {
          try {
            const handler = handlers[job.job_type];
            if (!handler) {
              throw new Error(`No handler registered for job_type: ${job.job_type}`);
            }
            await handler(job.payload, job);
            this.completeJobSuccess(job);
          } catch (err) {
            this.completeJobFailure(job, err);
          }
        })().finally(() => {
          this.activeJobPromises.delete(jobPromise);
        });

        this.activeJobPromises.add(jobPromise);
        batchPromises.push(jobPromise);
      }

      await Promise.allSettled(batchPromises);
      return claimed.length;
    };

    const p = run().finally(() => {
      this.jobPumpInflight = null;
    });
    this.jobPumpInflight = p;
    return await p;
  }
}
