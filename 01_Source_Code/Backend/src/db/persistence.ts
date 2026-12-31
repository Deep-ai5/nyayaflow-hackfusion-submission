import { AsyncLocalStorage } from 'node:async_hooks';
import cluster from 'node:cluster';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  sendPersistenceBatch,
  sendSqliteTxRequest,
  type ClusterSqliteJobSpec,
  type ClusterSqliteTxPayload,
  type ClusterSqliteTxRow,
} from '../cache/clusterIpc.ts';
import type {
  ApprovalRequest,
  AssistantConversation,
  AuditLog,
  AutonomyMode,
  CaseHistory,
  CategoryMaster,
  CitizenFeedback,
  EvidencePhotoRecord,
  ForumPost,
  Grievance,
  Incident,
  OutboxMessage,
  PersistenceStatusInfo,
  PersistedUserAccount,
  SlaAlert,
  WebhookBridgeConfig,
} from '../../../Other_Files/shared/types.ts';
import { deduplicateBatchRows, pgRepository } from './pgRepository.ts';
import {
  SupabaseSyncWorker,
  type DurableJobHandler,
  type DurableJobRecord,
  type SyncStatusInfo,
} from './supabaseSyncWorker.ts';

export type { DurableJobHandler, DurableJobRecord, SyncStatusInfo };

export type PersistedRecordType =
  | 'grievance'
  | 'incident'
  | 'approval'
  | 'audit_log'
  | 'outbox'
  | 'alert'
  | 'embedding_cache'
  | 'category_master'
  | 'runtime_config'
  | 'evidence_photo'
  | 'user_account'
  | 'citizen_feedback'
  | 'assistant_conversation'
  | 'forum_post'; // Read legacy forum rows; new writes use runtime_config with FRM- IDs.

export type PersistedRow = {
  record_id: string;
  record_type: PersistedRecordType;
  payload: Record<string, unknown>;
  updated_at: string;
};

export interface HydratedStoreState {
  snapshot?: import('../../../Other_Files/shared/workflow').Snapshot;
  grievances: Grievance[];
  incidents: Incident[];
  approvals: ApprovalRequest[];
  auditLogs: AuditLog[];
  outbox: OutboxMessage[];
  alerts: SlaAlert[];
  embeddings: { key: string; vector: number[] }[];
  categories: CategoryMaster[];
  autonomyMode?: AutonomyMode;
  webhookBridge?: WebhookBridgeConfig;
  policyBundle?: { version: number; label?: string; departments_csv?: string; categories_csv: string; fields_csv?: string; local_rules_csv?: string; activated_at: string };
  evidencePhotos: EvidencePhotoRecord[];
  users: PersistedUserAccount[];
  feedbacks: CitizenFeedback[];
  assistantConversations: AssistantConversation[];
  forumPosts: ForumPost[];
  latestUpdatedAt?: string;
}

interface SqliteStatementLike {
  run: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
}

interface SqliteDbLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
  close?: () => void;
}

interface TxBatchScope {
  sandbox?: true;
  inserts?: Set<string>;
  expectedVersions?: Map<string, number>;
  publications?: Array<() => void>;
  closed?: boolean;
  expectedCase?: { id: string; version: number };
  rows: PersistedRow[];
  replaceCategories?: CategoryMaster[];
  embeddings?: Map<string, number[]>;
  jobs?: ClusterSqliteJobSpec[];
}

const require = createRequire(import.meta.url);
const asyncTxStorage = new AsyncLocalStorage<TxBatchScope>();
const simulation = new AsyncLocalStorage<boolean>();
const SQLITE_WAL_CHECKPOINT_INTERVAL = 250;

function resolveSafeSqlitePath(customPath?: string): string {
  const defaultDir = path.resolve(process.cwd(), 'data');
  if (!customPath || !customPath.trim()) {
    return path.join(defaultDir, 'nyayaflow.sqlite');
  }
  const trimmed = customPath.trim();
  if (trimmed === ':memory:') return ':memory:';
  const resolved = path.resolve(process.cwd(), trimmed);
  const rootDir = path.resolve(process.cwd());
  if (!resolved.startsWith(rootDir + path.sep) && !resolved.startsWith('/tmp' + path.sep)) {
    throw new Error('NYAYAFLOW_SQLITE_PATH must remain inside workspace or /tmp.');
  }
  return resolved;
}

export function hydrateRowsIntoState(rawRows: PersistedRow[]): HydratedStoreState {
  const state: HydratedStoreState = {
    grievances: [],
    incidents: [],
    approvals: [],
    auditLogs: [],
    outbox: [],
    alerts: [],
    embeddings: [],
    categories: [],
    evidencePhotos: [],
    users: [],
    feedbacks: [],
    assistantConversations: [],
    forumPosts: [],
  };

  for (const row of rawRows) {
    if (!row.payload || typeof row.payload !== 'object') continue;
    switch (row.record_type) {
      case 'grievance':
        state.grievances.push(row.payload as unknown as Grievance);
        break;
      case 'incident':
        state.incidents.push(row.payload as unknown as Incident);
        break;
      case 'approval':
        state.approvals.push(row.payload as unknown as ApprovalRequest);
        break;
      case 'audit_log':
        state.auditLogs.push(row.payload as unknown as AuditLog);
        break;
      case 'outbox':
        state.outbox.push(row.payload as unknown as OutboxMessage);
        break;
      case 'alert':
        state.alerts.push(row.payload as unknown as SlaAlert);
        break;
      case 'embedding_cache': {
        const p = row.payload as { key?: string; vector?: number[] };
        if (typeof p.key === 'string' && Array.isArray(p.vector) && p.vector.length > 0) {
          state.embeddings.push({ key: p.key, vector: p.vector });
        }
        break;
      }
      case 'category_master':
        state.categories.push(row.payload as unknown as CategoryMaster);
        break;
      case 'forum_post':
      case 'runtime_config': {
        // A thread must never be interpreted as configuration, even if it has a key.
        if (row.record_id.startsWith('FRM-')) {
          if (row.payload.id === row.record_id) state.forumPosts.push(row.payload as unknown as ForumPost);
          break;
        }
        if (row.record_type === 'forum_post') break;
        const cfg = row.payload as {
          key?: string;
          mode?: AutonomyMode;
          config?: WebhookBridgeConfig;
          bundle?: HydratedStoreState['policyBundle'];
        };
        if (cfg.key === 'snapshot') state.snapshot = row.payload.snapshot as HydratedStoreState['snapshot'];
        if (cfg.key === 'autonomy_mode' && cfg.mode) {
          state.autonomyMode = cfg.mode;
        } else if (cfg.key === 'webhook_bridge' && cfg.config) {
          state.webhookBridge = cfg.config;
        } else if (cfg.key === 'active_policy_bundle' && cfg.bundle) {
          state.policyBundle = cfg.bundle;
        }
        break;
      }
      case 'evidence_photo':
        state.evidencePhotos.push(row.payload as unknown as EvidencePhotoRecord);
        break;
      case 'user_account':
        state.users.push(row.payload as unknown as PersistedUserAccount);
        break;
      case 'citizen_feedback':
        state.feedbacks.push(row.payload as unknown as CitizenFeedback);
        break;
      case 'assistant_conversation':
        state.assistantConversations.push(row.payload as unknown as AssistantConversation);
        break;
    }
    if (typeof row.updated_at === 'string' && (!state.latestUpdatedAt || row.updated_at > state.latestUpdatedAt)) {
      state.latestUpdatedAt = row.updated_at;
    }
  }

  return state;
}

/**
 * Multi-Replica Shared Source-of-Truth & Local-First ACID Persistence Engine:
 * 1. PostgreSQL / PgBouncer Pool (`DATABASE_URL` / `PGBOUNCER_URL` / `SUPABASE_DB_URL`) — atomic multi-row SQL tx
 * 2. Local SQLite WAL (`node:sqlite`) with Primary IPC Transaction Coordinator + optional Background Supabase Sync
 * 3. Supabase PostgREST (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`) when `forceMode: 'supabase'` or `NYAYAFLOW_REQUIRE_SHARED_DB=true`
 * 4. Memory mode (`NYAYAFLOW_PERSISTENCE=memory` or test runner default)
 */
export class NyayaFlowPersistence {
  private readonly url: string | undefined;
  private readonly serviceRoleKey: string | undefined;
  private readonly pgPoolActiveInMode: boolean;
  private readonly sqliteSyncMode: 'FULL' | 'NORMAL';
  private readonly sqlitePrimaryFlag: boolean;
  private readonly sqliteSyncFlag: boolean;
  private readonly rawMode: string;
  private readonly forceMode?: 'supabase' | 'sqlite' | 'memory';
  private backgroundSyncEnabled: boolean;
  private requestedMode: 'supabase' | 'sqlite' | 'memory';
  private sqlitePath: string | null;
  private sqliteDb: SqliteDbLike | null = null;
  private sqliteUpsertStmt: SqliteStatementLike | null = null;
  private sqliteDeleteByTypeStmt: SqliteStatementLike | null = null;
  private sqliteOutboxUpsertStmt: SqliteStatementLike | null = null;
  private sqliteOutboxDeleteByTypeStmt: SqliteStatementLike | null = null;
  private sqliteJobInsertStmt: SqliteStatementLike | null = null;
  private sqliteVersionCheckStmt: SqliteStatementLike | null = null;
  private readonly syncWorker: SupabaseSyncWorker;
  private warned = false;
  private txDepth = 0;
  private lastCountRefreshMs = 0;
  private sqliteWrites = 0;
  private sqliteTransactions = 0;
  private sqliteTotalWriteMs = 0;
  private remoteBatchCommits = 0;
  private remoteRowsWritten = 0;
  private readonly clusterIpcBatchMode: boolean;
  private readonly inflightRemoteFlushes = new Set<Promise<void>>();
  private pendingIpcRows: {
    record_id: string;
    record_type: PersistedRecordType;
    payload_json: string;
    updated_at: string;
  }[] = [];
  private pendingIpcFlushScheduled = false;
  private counts = {
    grievances: 0,
    incidents: 0,
    approvals: 0,
    audit_logs: 0,
    outbox: 0,
    alerts: 0,
    embeddings: 0,
  };

  constructor(options?: {
    env?: NodeJS.ProcessEnv;
    sqlitePath?: string;
    forceMode?: 'supabase' | 'sqlite' | 'memory';
    syncBatchSize?: number;
    syncIntervalMs?: number;
    jobPollIntervalMs?: number;
    jobConcurrency?: number;
    baseRetryDelayMs?: number;
  }) {
    const env = options?.env ?? process.env;
    this.url = env.SUPABASE_URL?.trim().replace(/\/$/, '') || undefined;
    this.serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || undefined;
    this.forceMode = options?.forceMode;
    this.sqliteSyncMode =
      (env.NYAYAFLOW_SQLITE_SYNC || 'NORMAL').trim().toUpperCase() === 'FULL' ? 'FULL' : 'NORMAL';
    this.sqlitePrimaryFlag = env.NYAYAFLOW_SQLITE_PRIMARY === 'true';
    this.sqliteSyncFlag = env.NYAYAFLOW_SQLITE_SYNC_SUPABASE === 'true';

    const isTestRunner =
      Boolean(env.NODE_TEST_CONTEXT) ||
      env.NODE_ENV === 'test' ||
      process.argv.some((a) => a.includes('--test'));

    const hasPgConnString = Boolean(
      (env.PGBOUNCER_URL || env.DATABASE_URL || env.SUPABASE_DB_URL || '').trim() &&
        !isTestRunner &&
        !options?.forceMode
    );
    this.pgPoolActiveInMode = hasPgConnString || (!options?.forceMode && pgRepository.isEnabled);

    const rawMode = (
      options?.forceMode ??
      env.NYAYAFLOW_PERSISTENCE ??
      (isTestRunner ? 'memory' : '')
    )
      .trim()
      .toLowerCase();
    this.rawMode = rawMode;

    if (rawMode === 'memory' || rawMode === 'disabled') {
      this.requestedMode = 'memory';
    } else if (this.sqlitePrimaryFlag || rawMode === 'hybrid' || rawMode === 'sqlite') {
      this.requestedMode = 'sqlite';
    } else if (rawMode === 'supabase' || rawMode === 'postgres') {
      if (
        !options?.forceMode &&
        !this.pgPoolActiveInMode &&
        env.NYAYAFLOW_REQUIRE_SHARED_DB !== 'true' &&
        this.url &&
        this.serviceRoleKey
      ) {
        if (!isTestRunner) {
          console.warn(
            '[Persistence] NYAYAFLOW_PERSISTENCE=supabase configured without DATABASE_URL/PGBOUNCER_URL/SUPABASE_DB_URL; using local SQLite for ACID workflow transactions with background Supabase sync.'
          );
        }
        this.requestedMode = 'sqlite';
      } else {
        this.requestedMode = 'supabase';
      }
    } else if (this.pgPoolActiveInMode) {
      this.requestedMode = 'supabase';
    } else if (this.url && this.serviceRoleKey && env.NYAYAFLOW_REQUIRE_SHARED_DB === 'true') {
      this.requestedMode = 'supabase';
    } else {
      if (this.url && this.serviceRoleKey && !isTestRunner) {
        console.warn(
          '[Persistence] SUPABASE_URL is configured without DATABASE_URL/PGBOUNCER_URL/SUPABASE_DB_URL; using local SQLite for workflow transactions with background Supabase sync.'
        );
      }
      this.requestedMode = 'sqlite';
    }

    this.backgroundSyncEnabled = this.computeBackgroundSyncEnabled();

    this.clusterIpcBatchMode =
      cluster.isWorker &&
      Number(env.NYAYAFLOW_ACTIVE_WORKERS || 1) > 1 &&
      !this.isSharedDbEnabled &&
      env.NYAYAFLOW_CLUSTER_SQLITE_IPC !== 'false';

    // CRITICAL: Only initialize local container SQLite when NOT using shared Postgres/Supabase
    // (unless forceMode === 'sqlite' or hybrid/sqlite-primary is explicitly requested)
    if (
      this.requestedMode === 'sqlite' ||
      (this.requestedMode === 'supabase' && !this.isSharedDbEnabled)
    ) {
      let resolved: string | null = null;
      try {
        const rawSqlitePath = options?.sqlitePath ?? env.NYAYAFLOW_SQLITE_PATH;
        const effectiveSqlitePath =
          !options?.sqlitePath &&
          rawSqlitePath === '/app/data/nyayaflow.sqlite' &&
          path.resolve(process.cwd()) !== path.resolve('/app')
            ? undefined
            : rawSqlitePath;
        resolved = resolveSafeSqlitePath(effectiveSqlitePath);
        this.initSqlite(resolved);
      } catch (err) {
        resolved = null;
        if (this.requestedMode === 'sqlite' && !this.warned) {
          this.warned = true;
          console.warn(
            `SQLite initialization unavailable; falling back to memory: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
      this.sqlitePath = resolved;
    } else {
      this.sqlitePath = null;
    }

    this.backgroundSyncEnabled = this.computeBackgroundSyncEnabled();

    this.syncWorker = new SupabaseSyncWorker({
      getDb: () => this.sqliteDb,
      isSyncEnabled: () => this.backgroundSyncEnabled && Boolean(this.sqliteDb),
      getSupabaseRestConfig: () => ({ url: this.url, serviceRoleKey: this.serviceRoleKey }),
      usePgPool: () => !this.isSharedDbEnabled && this.pgPoolActiveInMode && pgRepository.isEnabled,
      pgCommitBatch: async (rows, replaceCategories) =>
        await pgRepository.commitRecordsBatch(
          rows,
          replaceCategories ? { replaceCategories } : undefined
        ),
      batchSize: options?.syncBatchSize,
      syncIntervalMs: options?.syncIntervalMs,
      jobPollIntervalMs: options?.jobPollIntervalMs,
      jobConcurrency: options?.jobConcurrency,
      // Trail verification and a provider timeout can together exceed 30s.
      jobLockMs: 90_000,
      baseRetryDelayMs: options?.baseRetryDelayMs,
    });
  }

  private computeBackgroundSyncEnabled(): boolean {
    if (this.forceMode === 'supabase') return false;
    if (this.requestedMode !== 'sqlite') return false;
    if (this.sqliteSyncFlag || this.sqlitePrimaryFlag || this.rawMode === 'hybrid') {
      return true;
    }
    return Boolean((this.url && this.serviceRoleKey) || this.pgPoolActiveInMode);
  }

  public fallbackToSqlite(reason: string): boolean {
    if (this.requestedMode === 'sqlite' && this.sqliteDb) return true;
    pgRepository.disablePool();
    const candidates: string[] = [];
    try {
      candidates.push(resolveSafeSqlitePath(process.env.NYAYAFLOW_SQLITE_PATH));
    } catch (err) {
      try {
        fs.appendFileSync(
          '/tmp/nyayaflow-dev-startup.log',
          `[${new Date().toISOString()}] fallbackToSqlite skipped custom NYAYAFLOW_SQLITE_PATH: ${
            err instanceof Error ? err.message : String(err)
          }\n`
        );
      } catch {
        // Ignore log write failure
      }
    }
    candidates.push(
      path.join(path.resolve(process.cwd(), 'data'), 'nyayaflow.sqlite'),
      '/tmp/nyayaflow.sqlite',
      ':memory:'
    );

    const errors: string[] = [];
    for (const candidate of candidates) {
      try {
        this.initSqlite(candidate);
        this.sqlitePath = candidate;
        this.requestedMode = 'sqlite';
        this.backgroundSyncEnabled = this.computeBackgroundSyncEnabled();
        console.warn(`[Persistence] ${reason}; using local SQLite (${candidate}) for this session.`);
        return true;
      } catch (err) {
        errors.push(`${candidate}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const combinedErr = errors.join('; ');
    try {
      fs.appendFileSync(
        '/tmp/nyayaflow-dev-startup.log',
        `[${new Date().toISOString()}] fallbackToSqlite failed all candidates: ${combinedErr}\n`
      );
    } catch {
      // Ignore log write failure
    }
    console.warn(`[Persistence] ${reason}; SQLite fallback unavailable: ${combinedErr}`);
    return false;
  }

  private initSqlite(filePath: string): void {
    if (filePath !== ':memory:') {
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true });
    }
    const sqliteModule = require('node:sqlite') as {
      DatabaseSync: new (location: string) => SqliteDbLike;
    };
    const db = new sqliteModule.DatabaseSync(filePath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = ${this.sqliteSyncMode};
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -16000;
      PRAGMA mmap_size = 268435456;
      PRAGMA journal_size_limit = 67108864;
      PRAGMA busy_timeout = 10000;
      CREATE TABLE IF NOT EXISTS nyayaflow_records (
        record_id TEXT PRIMARY KEY,
        record_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_nyayaflow_records_type
        ON nyayaflow_records (record_type, updated_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_nyayaflow_submission_key
        ON nyayaflow_records (json_extract(payload,'$.submission_key')) WHERE record_type='grievance';
      CREATE TABLE IF NOT EXISTS nyayaflow_sync_outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        record_id TEXT NOT NULL UNIQUE,
        record_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        op TEXT NOT NULL DEFAULT 'UPSERT',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT,
        last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_nyayaflow_sync_outbox_retry
        ON nyayaflow_sync_outbox (next_retry_at, seq);
      -- Pending pre-upgrade writes must also pass the original PostgreSQL CHECK.
      UPDATE nyayaflow_sync_outbox SET record_type = 'runtime_config'
        WHERE record_type = 'forum_post' AND record_id GLOB 'FRM-*';
      CREATE TABLE IF NOT EXISTS nyayaflow_jobs (
        job_id TEXT PRIMARY KEY,
        job_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        next_run_at TEXT NOT NULL,
        locked_until TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_nyayaflow_jobs_due
        ON nyayaflow_jobs (status, next_run_at);
    `);
    this.sqliteDb = db;
    this.sqliteUpsertStmt = db.prepare(`
      INSERT INTO nyayaflow_records (record_id, record_type, payload, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(record_id) DO UPDATE SET
        record_type = excluded.record_type,
        payload = excluded.payload,
        updated_at = CASE
          WHEN excluded.updated_at >= nyayaflow_records.updated_at THEN excluded.updated_at
          ELSE nyayaflow_records.updated_at
        END
      WHERE CASE
        WHEN excluded.record_type = 'grievance'
          THEN COALESCE(CAST(json_extract(nyayaflow_records.payload, '$.case_version') AS INTEGER), 0)
            <= COALESCE(CAST(json_extract(excluded.payload, '$.case_version') AS INTEGER), 0)
        WHEN excluded.record_type = 'approval'
          THEN NOT (
            json_extract(nyayaflow_records.payload, '$.status') IN ('APPROVED', 'REJECTED', 'CONSUMED')
            AND json_extract(excluded.payload, '$.status') = 'PENDING'
          )
        WHEN excluded.record_type = 'runtime_config' AND excluded.record_id GLOB 'FRM-*'
          THEN (COALESCE(json_extract(excluded.payload, '$.case_version'), 0), excluded.updated_at)
            >= (COALESCE(json_extract(nyayaflow_records.payload, '$.case_version'), 0), nyayaflow_records.updated_at)
        ELSE 1
      END
    `);
    this.sqliteDeleteByTypeStmt = db.prepare(
      'DELETE FROM nyayaflow_records WHERE record_type = ?'
    );
    this.sqliteOutboxUpsertStmt = db.prepare(`
      INSERT OR REPLACE INTO nyayaflow_sync_outbox (
        record_id, record_type, payload, updated_at, op, attempts, next_retry_at, last_error
      ) VALUES (?, ?, ?, ?, ?, 0, NULL, NULL)
    `);
    this.sqliteOutboxDeleteByTypeStmt = db.prepare(
      'DELETE FROM nyayaflow_sync_outbox WHERE record_type = ?'
    );
    this.sqliteJobInsertStmt = db.prepare(`
      INSERT OR IGNORE INTO nyayaflow_jobs (
        job_id, job_type, payload, status, attempts, max_attempts, next_run_at, locked_until, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, 'PENDING', 0, ?, ?, NULL, NULL, ?, ?)
    `);
    this.sqliteVersionCheckStmt = db.prepare(
      `SELECT COALESCE(json_extract(payload, '$.case_version'), 0) AS version FROM nyayaflow_records WHERE record_id = ?`
    );
  }

  public get supabaseRestEnabled(): boolean {
    return this.requestedMode === 'supabase' && Boolean(this.url && this.serviceRoleKey);
  }

  public get postgresPoolEnabled(): boolean {
    return this.requestedMode === 'supabase' && pgRepository.isEnabled;
  }

  /**
   * True whenever either Supabase PostgREST or direct PostgreSQL/PgBouncer is configured as primary.
   */
  public get supabaseEnabled(): boolean {
    return this.supabaseRestEnabled || this.postgresPoolEnabled;
  }

  public get isSharedDbEnabled(): boolean {
    return this.requestedMode === 'supabase' && (this.supabaseRestEnabled || this.pgPoolActiveInMode);
  }

  public get isBackgroundSyncEnabled(): boolean {
    return this.backgroundSyncEnabled;
  }

  public get mode(): 'supabase' | 'sqlite' | 'memory' {
    if (this.supabaseEnabled) return 'supabase';
    if (this.requestedMode === 'supabase' && !this.supabaseEnabled) {
      return this.sqliteDb ? 'sqlite' : 'memory';
    }
    if (this.requestedMode === 'sqlite' && this.sqliteDb) return 'sqlite';
    return 'memory';
  }

  public get status(): 'disabled' | 'enabled' | 'misconfigured' {
    if (this.requestedMode === 'memory') return 'disabled';
    if (this.requestedMode === 'supabase' && !this.supabaseEnabled) return 'misconfigured';
    if (this.supabaseEnabled || this.sqliteDb) return 'enabled';
    return 'disabled';
  }

  public getSyncStatus(): SyncStatusInfo {
    return this.syncWorker.getSyncStatus();
  }

  public async flushSupabaseSync(
    maxBatches = 50,
    options?: { ignoreBackoff?: boolean }
  ): Promise<{ synced: number; failed: number; remaining: number; lastError: string | null }> {
    return await this.syncWorker.flushSupabaseSync(maxBatches, options);
  }

  public startBackgroundWorkers(
    handlers?: Record<string, DurableJobHandler>,
    options?: { runSync?: boolean; runJobs?: boolean }
  ): void {
    if (this.requestedMode === 'memory' || !this.sqliteDb) return;
    this.syncWorker.start(handlers, options);
  }

  public async stopBackgroundWorkers(waitMs = 3000): Promise<void> {
    await this.syncWorker.stop(waitMs);
  }

  public async processJobsOnce(
    handlers?: Record<string, DurableJobHandler>,
    maxJobs?: number
  ): Promise<number> {
    return await this.syncWorker.processJobsOnce(handlers, maxJobs);
  }

  public getMetricsStats(): {
    mode: 'supabase' | 'sqlite' | 'memory';
    sqlite_writes: number;
    sqlite_transactions: number;
    avg_write_ms: number;
    remote_batches?: number;
    remote_rows?: number;
    sync_status: SyncStatusInfo;
  } {
    return {
      mode: this.mode,
      sqlite_writes: this.sqliteWrites,
      sqlite_transactions: this.sqliteTransactions,
      avg_write_ms:
        this.sqliteWrites > 0
          ? Number((this.sqliteTotalWriteMs / this.sqliteWrites).toFixed(3))
          : 0,
      remote_batches: this.remoteBatchCommits,
      remote_rows: this.remoteRowsWritten,
      sync_status: this.getSyncStatus(),
    };
  }

  public getStatus(forceRefresh = false): PersistenceStatusInfo & { sync_status: SyncStatusInfo } {
    const now = Date.now();
    if ((forceRefresh || now - this.lastCountRefreshMs > 2000) && this.sqliteDb) {
      this.refreshSqliteCounts();
      this.lastCountRefreshMs = now;
    }
    return {
      mode: this.mode,
      status: this.status,
      sqlite_active: Boolean(this.sqliteDb),
      supabase_configured: Boolean(
        this.supabaseEnabled || (this.url && this.serviceRoleKey) || this.pgPoolActiveInMode
      ),
      pgvector_ready: Boolean(this.supabaseEnabled || (this.url && this.serviceRoleKey) || this.pgPoolActiveInMode),
      persisted_counts: { ...this.counts },
      sync_status: this.getSyncStatus(),
    };
  }

  private refreshSqliteCounts(): void {
    if (!this.sqliteDb) return;
    try {
      const rows = this.sqliteDb
        .prepare('SELECT record_type, COUNT(*) AS cnt FROM nyayaflow_records GROUP BY record_type')
        .all() as { record_type: string; cnt: number }[];
      const map = new Map(rows.map((r) => [r.record_type, Number(r.cnt)]));
      this.counts = {
        grievances: map.get('grievance') ?? 0,
        incidents: map.get('incident') ?? 0,
        approvals: map.get('approval') ?? 0,
        audit_logs: map.get('audit_log') ?? 0,
        outbox: map.get('outbox') ?? 0,
        alerts: map.get('alert') ?? 0,
        embeddings: map.get('embedding_cache') ?? 0,
      };
    } catch {
      // Ignore count refresh failures
    }
  }

  private maybeCheckpointSqlite(): void {
    if (!this.sqliteDb || this.sqliteTransactions <= 0) return;
    if (this.sqliteTransactions % SQLITE_WAL_CHECKPOINT_INTERVAL === 0) {
      try {
        this.sqliteDb.exec('PRAGMA wal_checkpoint(PASSIVE)');
      } catch {
        // Passive checkpoint is best-effort
      }
    }
  }

  public get isSandbox(): boolean {
    return asyncTxStorage.getStore()?.sandbox === true;
  }

  public get deliverySuppressed(): boolean {
    return this.isSandbox || simulation.getStore() === true;
  }

  // Clock simulations can persist their workflow changes, but never send them.
  public withoutLiveDelivery<T>(fn: () => T): T {
    return simulation.run(true, fn);
  }

  public runInSandbox<T>(fn: () => T): T {
    // Shadow even an enclosing transaction. Nested writes are discarded, while
    // omitting the publication queue lets each step update its scratch store.
    return asyncTxStorage.run({ sandbox: true, rows: [] }, fn);
  }

  /**
   * Executes synchronous multi-write blocks. When running inside an async
   * `runInTransactionAsync` context, rows automatically accumulate into that
   * request's isolated AsyncLocalStorage batch so concurrent requests never mix.
   */
  public runInTransaction<T>(fn: () => T): T {
    const existingScope = asyncTxStorage.getStore();
    if (existingScope && !existingScope.closed) {
      return fn();
    }
    if (this.requestedMode === 'memory') {
      const scope: TxBatchScope = { rows: [], publications: [] };
      const result = asyncTxStorage.run(scope, fn);
      scope.closed = true;
      for (const publish of scope.publications!) publish();
      return result;
    }
    if (this.isSharedDbEnabled) {
      const scope: TxBatchScope = { rows: [], publications: [] };
      const result = asyncTxStorage.run(scope, fn);
      scope.closed = true;
      if (scope.rows.length > 0 || scope.replaceCategories) {
        const p = this.commitBatchScope(scope).then(() => {
          for (const publish of scope.publications!) publish();
        }).catch((err) => {
          if (!this.warned) {
            this.warned = true;
            console.warn(
              `[Persistence] Shared DB batch commit error: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        });
        this.trackRemotePromise(p);
      } else {
        for (const publish of scope.publications!) publish();
      }
      return result;
    }

    if (!this.sqliteDb) {
      return fn();
    }
    if (this.clusterIpcBatchMode) {
      const scope: TxBatchScope = { rows: [], publications: [] };
      const result = asyncTxStorage.run(scope, fn);
      scope.closed = true;
      if (scope.rows.length > 0 || scope.replaceCategories || (scope.jobs?.length ?? 0) > 0) {
        const p = this.commitViaClusterIpc(scope)
          .then(() => {
            for (const publish of scope.publications ?? []) publish();
          })
          .catch((err) => {
            if (!this.warned) {
              this.warned = true;
              console.warn(
                `[Persistence] Cluster IPC SQLite commit error: ${
                  err instanceof Error ? err.message : String(err)
                }`
              );
            }
          });
        this.trackRemotePromise(p);
      } else {
        for (const publish of scope.publications ?? []) publish();
      }
      return result;
    }
    const scope: TxBatchScope = { rows: [], publications: [] };
    const result = asyncTxStorage.run(scope, fn);
    scope.closed = true;
    this.commitSqliteScopeSync(scope);
    for (const publish of scope.publications!) publish();
    return result;
  }

  expectInsert(id: string) {
    const scope = asyncTxStorage.getStore();
    if (scope && !scope.closed) (scope.inserts ??= new Set()).add(id);
  }

  expectVersion(g: Pick<Grievance, 'id' | 'case_version'> | ForumPost) {
    const scope = asyncTxStorage.getStore();
    if (scope && !scope.closed) (scope.expectedVersions ??= new Map()).set(g.id, g.case_version ?? 0);
  }

  afterCommit(publish: () => void) {
    const scope = asyncTxStorage.getStore();
    if (scope?.publications && !scope.closed) scope.publications.push(publish);
    else publish();
  }

  public enqueueJob(
    jobType: string,
    payload: Record<string, unknown>,
    options?: {
      jobId?: string;
      maxAttempts?: number;
      delayMs?: number;
      nextRunAt?: string;
    }
  ): string {
    const jobId = options?.jobId || `JOB-${crypto.randomUUID()}`;
    if (this.requestedMode === 'memory') return jobId;

    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const nextRunAt =
      options?.nextRunAt ||
      (options?.delayMs && options.delayMs > 0
        ? new Date(nowMs + options.delayMs).toISOString()
        : createdAt);
    const maxAttempts = Math.max(1, Math.floor(options?.maxAttempts ?? 5));
    const jobSpec: ClusterSqliteJobSpec = {
      job_id: jobId,
      job_type: jobType,
      payload_json: JSON.stringify(payload ?? {}),
      max_attempts: maxAttempts,
      next_run_at: nextRunAt,
      created_at: createdAt,
    };

    const activeScope = asyncTxStorage.getStore();
    if (activeScope && !activeScope.closed) {
      if (!activeScope.sandbox) {
        (activeScope.jobs ??= []).push(jobSpec);
      }
      return jobId;
    }

    if (this.clusterIpcBatchMode) {
      const p = sendSqliteTxRequest({ rows: [], jobs: [jobSpec] })
        .then((res) => {
          if (!res.ok) {
            throw new Error(res.error || 'Primary SQLite job enqueue failed');
          }
        })
        .catch((err) => {
          if (!this.warned) {
            this.warned = true;
            console.warn(
              `[Persistence] Cluster IPC job enqueue failed: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        });
      this.trackRemotePromise(p);
      return jobId;
    }

    if (this.sqliteDb && this.sqliteJobInsertStmt) {
      if (this.txDepth > 0) {
        this.sqliteJobInsertStmt.run(
          jobSpec.job_id,
          jobSpec.job_type,
          jobSpec.payload_json,
          jobSpec.max_attempts,
          jobSpec.next_run_at,
          jobSpec.created_at,
          jobSpec.created_at
        );
      } else {
        this.commitSqliteTx({ rows: [], jobs: [jobSpec] });
      }
    }

    return jobId;
  }

  /**
   * Awaited transactional execution: guarantees all writes performed during `fn`
   * are durably committed to PostgreSQL/Supabase or Primary SQLite BEFORE the API responds to clients.
   */
  public async runInTransactionAsync<T>(
    fn: () => Promise<T> | T,
    options?: { embeddings?: Map<string, number[]>; expectedCase?: { id: string; version: number } }
  ): Promise<T> {
    const existingScope = asyncTxStorage.getStore();
    if (existingScope && !existingScope.closed) {
      if (options?.expectedCase) {
        this.expectVersion({
          id: options.expectedCase.id,
          case_version: options.expectedCase.version,
        });
      }
      if (options?.embeddings) {
        existingScope.embeddings = options.embeddings;
      }
      return await fn();
    }
    const scope: TxBatchScope = { rows: [], publications: [], ...options };
    // Stage across awaits, then perform an atomic SQLite/IPC/PG transaction. Never
    // leave a connection inside BEGIN while another request can use it.
    let result: T;
    try {
      result = await asyncTxStorage.run(scope, fn);
    } finally {
      scope.closed = true;
    }
    if (scope.rows.length || scope.replaceCategories || (scope.jobs?.length ?? 0) > 0) {
      if (this.isSharedDbEnabled) {
        await this.commitBatchScope(scope);
      } else if (this.requestedMode !== 'memory') {
        if (this.clusterIpcBatchMode) {
          await this.commitViaClusterIpc(scope);
        } else {
          this.commitSqliteScopeSync(scope);
        }
      }
    }
    for (const publish of scope.publications!) publish();
    return result;
  }

  private buildSqliteTxPayload(scope: TxBatchScope): ClusterSqliteTxPayload {
    const deduped = deduplicateBatchRows(scope.rows);
    const expected = new Map(scope.expectedVersions);
    if (scope.expectedCase) expected.set(scope.expectedCase.id, scope.expectedCase.version);

    const rows: ClusterSqliteTxRow[] = deduped.map((r) => ({
      record_id: r.record_id,
      record_type: r.record_type,
      payload_json: JSON.stringify(r.payload),
      updated_at: r.updated_at,
    }));

    return {
      rows,
      ...(scope.inserts?.size ? { inserts: Array.from(scope.inserts) } : {}),
      ...(expected.size ? { expectedVersions: Array.from(expected.entries()) } : {}),
      ...(scope.expectedCase ? { expectedCase: scope.expectedCase } : {}),
      ...(scope.replaceCategories ? { replaceCategories: scope.replaceCategories } : {}),
      ...(scope.jobs?.length ? { jobs: scope.jobs } : {}),
    };
  }

  private async commitViaClusterIpc(scope: TxBatchScope): Promise<void> {
    const txPayload = this.buildSqliteTxPayload(scope);
    if (
      txPayload.rows.length === 0 &&
      !txPayload.replaceCategories &&
      !(txPayload.jobs?.length) &&
      !(txPayload.inserts?.length) &&
      !(txPayload.expectedVersions?.length)
    ) {
      return;
    }
    const t0 = performance.now();
    const res = await sendSqliteTxRequest(txPayload);
    if (!res.ok) {
      throw new Error(res.error || 'Primary SQLite transaction failed');
    }
    this.sqliteTransactions += 1;
    this.sqliteWrites += txPayload.rows.length;
    this.sqliteTotalWriteMs += performance.now() - t0;
    this.lastCountRefreshMs = 0;
  }

  private commitSqliteScopeSync(scope: TxBatchScope): void {
    if (!this.sqliteDb) return;
    const txPayload = this.buildSqliteTxPayload(scope);
    this.commitSqliteTx(txPayload);
  }

  public commitSqliteTx(tx: ClusterSqliteTxPayload): number {
    if (this.isSandbox || !this.sqliteDb || !this.sqliteUpsertStmt) return 0;
    const hasWork =
      tx.rows.length > 0 ||
      Boolean(tx.replaceCategories) ||
      (tx.jobs?.length ?? 0) > 0 ||
      (tx.inserts?.length ?? 0) > 0 ||
      (tx.expectedVersions?.length ?? 0) > 0 ||
      Boolean(tx.expectedCase);
    if (!hasWork) return 0;

    const t0 = performance.now();
    const expected = new Map<string, number>(tx.expectedVersions ?? []);
    if (tx.expectedCase) expected.set(tx.expectedCase.id, tx.expectedCase.version);

    const isOuter = this.txDepth === 0;
    let beganTx = false;
    if (isOuter) {
      this.sqliteDb.exec('BEGIN IMMEDIATE');
      beganTx = true;
      this.txDepth += 1;
    }

    try {
      if ((expected.size > 0 || (tx.inserts?.length ?? 0) > 0) && this.sqliteVersionCheckStmt) {
        for (const [id, version] of expected) {
          const prior = this.sqliteVersionCheckStmt.all(id)[0] as { version: number } | undefined;
          if (prior?.version !== version) {
            throw new Error('Concurrent case update; refresh before writing');
          }
        }
        for (const id of tx.inserts ?? []) {
          if (this.sqliteVersionCheckStmt.all(id).length > 0) {
            throw new Error('Concurrent case update; duplicate ID');
          }
        }
      }

      if (tx.replaceCategories) {
        const categories = tx.replaceCategories as CategoryMaster[];
        this.sqliteDeleteByTypeStmt?.run('category_master');
        const nowIso = new Date().toISOString();
        for (const c of categories) {
          this.sqliteUpsertStmt.run(
            `CAT:${c.category_id}`,
            'category_master',
            JSON.stringify(c),
            nowIso
          );
          this.sqliteWrites += 1;
        }
        if (this.backgroundSyncEnabled && this.sqliteOutboxUpsertStmt) {
          this.sqliteOutboxDeleteByTypeStmt?.run('category_master');
          this.sqliteOutboxUpsertStmt.run(
            '__REPLACE_CATEGORIES__',
            'category_master',
            JSON.stringify(categories),
            nowIso,
            'REPLACE_CATEGORIES'
          );
        }
      }

      for (const row of tx.rows) {
        const info = this.sqliteUpsertStmt.run(
          row.record_id,
          row.record_type,
          row.payload_json,
          row.updated_at
        ) as { changes?: number } | undefined;
        this.sqliteWrites += 1;
        if (
          this.backgroundSyncEnabled &&
          this.sqliteOutboxUpsertStmt &&
          (info?.changes ?? 1) > 0
        ) {
          this.sqliteOutboxUpsertStmt.run(
            row.record_id,
            row.record_type,
            row.payload_json,
            row.updated_at,
            'UPSERT'
          );
        }
      }

      if (tx.jobs && tx.jobs.length > 0 && this.sqliteJobInsertStmt) {
        for (const job of tx.jobs) {
          this.sqliteJobInsertStmt.run(
            job.job_id,
            job.job_type,
            job.payload_json,
            job.max_attempts,
            job.next_run_at,
            job.created_at,
            job.created_at
          );
        }
      }

      if (beganTx) {
        this.sqliteDb.exec('COMMIT');
        this.sqliteTransactions += 1;
        this.maybeCheckpointSqlite();
      }
      this.sqliteTotalWriteMs += performance.now() - t0;
      this.lastCountRefreshMs = 0;
      return tx.rows.length;
    } catch (err) {
      if (beganTx) {
        try {
          this.sqliteDb.exec('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed/i.test(msg)) {
        throw new Error('Concurrent case update; duplicate ID');
      }
      throw err;
    } finally {
      if (beganTx) {
        this.txDepth = Math.max(0, this.txDepth - 1);
      }
    }
  }

  public async flushAsync(): Promise<void> {
    if (this.inflightRemoteFlushes.size === 0) return;
    await Promise.allSettled(Array.from(this.inflightRemoteFlushes));
  }

  private trackRemotePromise(p: Promise<void>): void {
    this.inflightRemoteFlushes.add(p);
    void p.finally(() => {
      this.inflightRemoteFlushes.delete(p);
    });
  }

  private async commitBatchScope(scope: TxBatchScope): Promise<void> {
    const deduped = deduplicateBatchRows(scope.rows);
    if (deduped.length === 0 && !scope.replaceCategories) return;

    if (pgRepository.isEnabled) {
      await pgRepository.commitRecordsBatch(deduped, {
        inserts: scope.inserts,
        expectedCase: scope.expectedCase,
        expectedVersions: scope.expectedVersions,
        embeddings: scope.embeddings,
        replaceCategories: scope.replaceCategories,
      });
      this.remoteBatchCommits += 1;
      this.remoteRowsWritten += deduped.length;
      this.bumpMemoryCountsFromRows(deduped);
      return;
    }

    if (this.supabaseRestEnabled) {
      // A PostgREST upsert cannot atomically compare versions, insert a new
      // case, and commit all of its notifications and approval changes.
      if (scope.expectedCase || scope.expectedVersions?.size || scope.inserts?.size || scope.replaceCategories) {
        throw Error('Versioned workflow changes require a PostgreSQL pool.');
      }
      await this.upsertSupabaseBatch(deduped, scope.replaceCategories);
      this.remoteBatchCommits += 1;
      this.remoteRowsWritten += deduped.length;
      this.bumpMemoryCountsFromRows(deduped);
    }
  }

  private bumpMemoryCountsFromRows(rows: PersistedRow[]): void {
    for (const r of rows) {
      if (r.record_type === 'grievance') this.counts.grievances += 1;
      else if (r.record_type === 'incident') this.counts.incidents += 1;
      else if (r.record_type === 'approval') this.counts.approvals += 1;
      else if (r.record_type === 'audit_log') this.counts.audit_logs += 1;
      else if (r.record_type === 'outbox') this.counts.outbox += 1;
      else if (r.record_type === 'alert') this.counts.alerts += 1;
      else if (r.record_type === 'embedding_cache') this.counts.embeddings += 1;
    }
  }

  private flushPendingIpcBatch(): void {
    this.pendingIpcFlushScheduled = false;
    if (this.pendingIpcRows.length === 0) return;
    const batch = this.pendingIpcRows;
    this.pendingIpcRows = [];
    if (this.clusterIpcBatchMode) {
      const p = sendSqliteTxRequest({ rows: batch })
        .then((res) => {
          if (!res.ok) {
            throw new Error(res.error || 'Primary SQLite batch transaction failed');
          }
          this.sqliteTransactions += 1;
        })
        .catch((err) => {
          if (!this.warned) {
            this.warned = true;
            console.warn(
              `[Persistence] SQLite IPC batch error: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        });
      this.trackRemotePromise(p);
    } else if (!sendPersistenceBatch(batch)) {
      this.writeSqliteBatch(batch);
    } else {
      this.sqliteTransactions += 1;
    }
  }

  public writeSqliteBatch(
    rows: Array<{
      record_id: string;
      record_type: PersistedRecordType;
      payload_json?: string;
      payload?: Record<string, unknown>;
      updated_at: string;
    }>
  ): void {
    if (this.isSandbox || !this.sqliteDb || !this.sqliteUpsertStmt || rows.length === 0) return;
    const txRows: ClusterSqliteTxRow[] = rows.map((row) => ({
      record_id: row.record_id,
      record_type: row.record_type,
      payload_json: row.payload_json ?? JSON.stringify(row.payload ?? {}),
      updated_at: row.updated_at,
    }));
    this.commitSqliteTx({ rows: txRows });
  }

  private writeLocalSqlite(row: PersistedRow): void {
    if (!this.sqliteUpsertStmt) return;
    const t0 = performance.now();
    const payloadJson = JSON.stringify(row.payload);
    if (this.clusterIpcBatchMode) {
      this.pendingIpcRows.push({
        record_id: row.record_id,
        record_type: row.record_type,
        payload_json: payloadJson,
        updated_at: row.updated_at,
      });
      this.sqliteWrites += 1;
      this.sqliteTotalWriteMs += performance.now() - t0;
      this.lastCountRefreshMs = 0;
      if (this.txDepth === 0 && !this.pendingIpcFlushScheduled) {
        this.pendingIpcFlushScheduled = true;
        setImmediate(() => this.flushPendingIpcBatch());
      }
      return;
    }

    const txRow: ClusterSqliteTxRow = {
      record_id: row.record_id,
      record_type: row.record_type,
      payload_json: payloadJson,
      updated_at: row.updated_at,
    };
    if (this.txDepth > 0) {
      const info = this.sqliteUpsertStmt.run(
        txRow.record_id,
        txRow.record_type,
        txRow.payload_json,
        txRow.updated_at
      ) as { changes?: number } | undefined;
      this.sqliteWrites += 1;
      if (
        this.backgroundSyncEnabled &&
        this.sqliteOutboxUpsertStmt &&
        (info?.changes ?? 1) > 0
      ) {
        this.sqliteOutboxUpsertStmt.run(
          txRow.record_id,
          txRow.record_type,
          txRow.payload_json,
          txRow.updated_at,
          'UPSERT'
        );
      }
      this.sqliteTotalWriteMs += performance.now() - t0;
      this.lastCountRefreshMs = 0;
      return;
    }

    this.commitSqliteTx({ rows: [txRow] });
  }

  private buildSupabaseHeaders(extra?: Record<string, string>): Record<string, string> {
    const key = this.serviceRoleKey ?? '';
    const isOpaqueSecretKey = key.startsWith('sb_');
    return {
      apikey: key,
      ...(!isOpaqueSecretKey ? { Authorization: `Bearer ${key}` } : {}),
      ...extra,
    };
  }

  private async upsertSupabaseBatch(
    rows: PersistedRow[],
    replaceCategories?: CategoryMaster[]
  ): Promise<void> {
    if (!this.supabaseRestEnabled || !this.url || !this.serviceRoleKey) return;

    const allRows = [...rows];
    if (replaceCategories) {
      await fetch(`${this.url}/rest/v1/nyayaflow_records?record_type=eq.category_master`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(6000),
        headers: this.buildSupabaseHeaders({ Prefer: 'return=minimal' }),
      }).catch(() => undefined);
      const nowIso = new Date().toISOString();
      for (const c of replaceCategories) {
        allRows.push({
          record_id: `CAT:${c.category_id}`,
          record_type: 'category_master',
          payload: c as unknown as Record<string, unknown>,
          updated_at: nowIso,
        });
      }
    }

    const deduped = deduplicateBatchRows(allRows);
    if (deduped.length === 0) return;

    const chunkSize = 100;
    for (let i = 0; i < deduped.length; i += chunkSize) {
      const chunk = deduped.slice(i, i + chunkSize);
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const response = await fetch(
            `${this.url}/rest/v1/nyayaflow_records?on_conflict=record_id`,
            {
              method: 'POST',
              signal: AbortSignal.timeout(8000),
              headers: this.buildSupabaseHeaders({
                'Content-Type': 'application/json',
                Prefer: 'resolution=merge-duplicates,return=minimal',
              }),
              body: JSON.stringify(chunk),
            }
          );
          if (response.ok) break;
          const retryable = response.status === 429 || response.status >= 500;
          if (!retryable || attempt === 3) {
            if (!this.warned) {
              this.warned = true;
              console.warn(`Supabase batch persistence failed (${response.status}).`);
            }
            break;
          }
        } catch (error) {
          if (attempt === 3 && !this.warned) {
            this.warned = true;
            console.warn(
              `Supabase persistence error after retries: ${
                error instanceof Error ? error.message : String(error)
              }`
            );
          }
        }
        await new Promise((r) => setTimeout(r, 120 * 2 ** (attempt - 1)));
      }
    }
  }

  private persist(row: PersistedRow): void {
    if (this.requestedMode === 'memory') return;

    const activeScope = asyncTxStorage.getStore();
    if (activeScope && !activeScope.closed) {
      if (!activeScope.sandbox) activeScope.rows.push(row);
      return;
    }

    if (this.isSharedDbEnabled) {
      const p = this.commitBatchScope({ rows: [row] }).catch((err) => {
        if (!this.warned) {
          this.warned = true;
          console.warn(
            `[Persistence] Async shared write failed: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      });
      this.trackRemotePromise(p);
      return;
    }

    this.writeLocalSqlite(row);
  }

  public persistGrievance(grievance: Grievance): void {
    this.persist({
      record_id: grievance.id,
      record_type: 'grievance',
      payload: grievance as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    });
  }

  public persistIncident(incident: Incident, create = false): void {
    if (create) this.expectInsert(incident.incident_id);
    else this.expectVersion({ id: incident.incident_id, case_version: incident.case_version ?? 0 });
    incident.case_version = (incident.case_version ?? 0) + 1;
    this.persist({
      record_id: incident.incident_id,
      record_type: 'incident',
      payload: incident as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    });
  }

  public persistApproval(approval: ApprovalRequest): void {
    this.persist({
      record_id: approval.approval_id,
      record_type: 'approval',
      payload: approval as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    });
  }

  public persistAuditLog(log: AuditLog): void {
    this.persist({
      record_id: log.log_id,
      record_type: 'audit_log',
      payload: log as unknown as Record<string, unknown>,
      updated_at: log.timestamp,
    });
  }

  public persistOutboxMessage(message: OutboxMessage): void {
    this.persist({
      record_id: message.message_id,
      record_type: 'outbox',
      payload: message as unknown as Record<string, unknown>,
      updated_at: message.updated_at ?? message.created_at,
    });
  }

  public persistAlert(alert: SlaAlert): void {
    this.persist({
      record_id: alert.alert_id,
      record_type: 'alert',
      payload: alert as unknown as Record<string, unknown>,
      updated_at: alert.created_at,
    });
  }

  public persistFeedback(feedback: CitizenFeedback): void {
    this.persist({
      record_id: feedback.feedback_id,
      record_type: 'citizen_feedback',
      payload: feedback as unknown as Record<string, unknown>,
      updated_at: feedback.created_at,
    });
  }

  public persistAssistantConversation(conv: AssistantConversation): void {
    this.persist({
      record_id: conv.conversation_id,
      record_type: 'assistant_conversation',
      payload: conv as unknown as Record<string, unknown>,
      updated_at: conv.updated_at,
    });
  }

  public persistEmbedding(key: string, vector: number[]): void {
    if (!key || vector.length === 0) return;
    this.persist({
      record_id: `EMB:${key}`,
      record_type: 'embedding_cache',
      payload: { key, vector },
      updated_at: new Date().toISOString(),
    });
  }

  public persistCategory(category: CategoryMaster): void {
    this.persist({
      record_id: `CAT:${category.category_id}`,
      record_type: 'category_master',
      payload: category as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    });
  }

  public persistForumPost(post: ForumPost): void {
    if (!post.id.startsWith('FRM-')) throw new Error('Invalid forum post ID');
    // runtime_config is available on every deployment and loaded without a row cap.
    // Keep case_version at the top level for expectVersion and outbox replication.
    this.persist({
      record_id: post.id,
      record_type: 'runtime_config',
      payload: post as unknown as Record<string, unknown>,
      updated_at: post.updated_at || post.created_at,
    });
  }

  public replaceCategories(categories: CategoryMaster[]): void {
    if (this.requestedMode === 'memory') return;
    const activeScope = asyncTxStorage.getStore();
    if (activeScope && !activeScope.closed) {
      if (!activeScope.sandbox) {
        activeScope.replaceCategories = categories;
      }
      return;
    }
    if (this.isSharedDbEnabled) {
      const p = this.commitBatchScope({ rows: [], replaceCategories: categories }).catch(() => undefined);
      this.trackRemotePromise(p);
      return;
    }
    if (this.clusterIpcBatchMode) {
      const p = sendSqliteTxRequest({ rows: [], replaceCategories: categories }).then((res) => {
        if (!res.ok) throw new Error(res.error || 'Primary SQLite category replace failed');
        this.sqliteTransactions += 1;
      }).catch(() => undefined);
      this.trackRemotePromise(p);
      return;
    }
    if (this.txDepth > 0) {
      if (this.sqliteDeleteByTypeStmt) {
        this.sqliteDeleteByTypeStmt.run('category_master');
      }
      const nowIso = new Date().toISOString();
      for (const c of categories) {
        this.sqliteUpsertStmt?.run(
          `CAT:${c.category_id}`,
          'category_master',
          JSON.stringify(c),
          nowIso
        );
        this.sqliteWrites += 1;
      }
      if (this.backgroundSyncEnabled && this.sqliteOutboxUpsertStmt) {
        this.sqliteOutboxDeleteByTypeStmt?.run('category_master');
        this.sqliteOutboxUpsertStmt.run(
          '__REPLACE_CATEGORIES__',
          'category_master',
          JSON.stringify(categories),
          nowIso,
          'REPLACE_CATEGORIES'
        );
      }
      return;
    }
    this.commitSqliteTx({ rows: [], replaceCategories: categories });
  }

  public persistSnapshot(snapshot: NonNullable<HydratedStoreState['snapshot']>): void {
    this.persist({
      record_id: 'CFG:snapshot',
      record_type: 'runtime_config',
      payload: { key: 'snapshot', snapshot },
      updated_at: new Date().toISOString(),
    });
  }

  public persistAutonomyMode(mode: AutonomyMode): void {
    this.persist({
      record_id: 'CFG:autonomy_mode',
      record_type: 'runtime_config',
      payload: { key: 'autonomy_mode', mode },
      updated_at: new Date().toISOString(),
    });
  }

  public persistWebhookBridge(config: WebhookBridgeConfig): void {
    this.persist({
      record_id: 'CFG:webhook_bridge',
      record_type: 'runtime_config',
      payload: { key: 'webhook_bridge', config },
      updated_at: new Date().toISOString(),
    });
  }

  public persistPolicyBundle(bundle: NonNullable<HydratedStoreState['policyBundle']>): void {
    this.persist({
      record_id: 'CFG:active_policy_bundle',
      record_type: 'runtime_config',
      payload: { key: 'active_policy_bundle', bundle },
      updated_at: bundle.activated_at || new Date().toISOString(),
    });
  }

  public persistEvidencePhoto(record: EvidencePhotoRecord): void {
    this.persist({
      record_id: `EVIDENCE:${record.grievance_id}`,
      record_type: 'evidence_photo',
      payload: record as unknown as Record<string, unknown>,
      updated_at: record.uploaded_at,
    });
  }

  public persistUserAccount(user: PersistedUserAccount): void {
    this.persist({
      record_id: `USER:${user.user_id}`,
      record_type: 'user_account',
      payload: user as unknown as Record<string, unknown>,
      updated_at: user.created_at,
    });
  }

  public async loadAll(): Promise<HydratedStoreState> {
    if (this.requestedMode === 'memory') return hydrateRowsIntoState([]);

    let rawRows: PersistedRow[] = [];

    if (this.isSharedDbEnabled && pgRepository.isEnabled) {
      rawRows = await pgRepository.loadAllRecords(10_000);
    }

    if (rawRows.length === 0 && this.supabaseRestEnabled && this.url && this.serviceRoleKey) {
      try {
        const resp = await fetch(
          `${this.url}/rest/v1/nyayaflow_records?select=record_id,record_type,payload,updated_at&order=updated_at.desc&limit=10000`,
          {
            signal: AbortSignal.timeout(8000),
            headers: this.buildSupabaseHeaders(),
          }
        );
        if (resp.ok) {
          const json = (await resp.json()) as PersistedRow[];
          if (Array.isArray(json)) rawRows = json;
        }
      } catch (err) {
        console.warn(
          `Supabase startup hydration skipped (${err instanceof Error ? err.message : String(err)}).`
        );
      }
    }

    if (rawRows.length === 0 && this.sqliteDb) {
      try {
        const configRows = this.sqliteDb
          .prepare(
            "SELECT record_id, record_type, payload, updated_at FROM nyayaflow_records WHERE record_type IN ('category_master', 'runtime_config', 'user_account','grievance','approval','incident','forum_post')"
          )
          .all() as {
          record_id: string;
          record_type: PersistedRecordType;
          payload: string;
          updated_at: string;
        }[];
        const opRows = this.sqliteDb
          .prepare(
            `SELECT * FROM (SELECT record_id, record_type, payload, updated_at FROM nyayaflow_records WHERE record_type NOT IN ('category_master', 'runtime_config', 'user_account','grievance','approval','incident','forum_post','evidence_photo') ORDER BY updated_at DESC LIMIT 10000)
             UNION ALL SELECT * FROM (SELECT record_id, record_type, payload, updated_at FROM nyayaflow_records WHERE record_type='evidence_photo' ORDER BY updated_at DESC LIMIT 32)`
          )
          .all() as {
          record_id: string;
          record_type: PersistedRecordType;
          payload: string;
          updated_at: string;
        }[];
        rawRows = [...configRows, ...opRows].map((r) => ({
          record_id: r.record_id,
          record_type: r.record_type,
          payload: JSON.parse(r.payload) as Record<string, unknown>,
          updated_at: r.updated_at,
        }));
      } catch (error) {
        if (process.env.NODE_ENV === 'production') throw error;
        rawRows = [];
      }
    }

    const hydrated = hydrateRowsIntoState(rawRows);
    if (this.sqliteDb) {
      this.refreshSqliteCounts();
      this.lastCountRefreshMs = Date.now();
    } else {
      this.counts = {
        grievances: hydrated.grievances.length,
        incidents: hydrated.incidents.length,
        approvals: hydrated.approvals.length,
        audit_logs: hydrated.auditLogs.length,
        outbox: hydrated.outbox.length,
        alerts: hydrated.alerts.length,
        embeddings: hydrated.embeddings.length,
      };
    }
    return hydrated;
  }

  public async fetchDeltaSince(sinceIso: string, limit = 500): Promise<PersistedRow[]> {
    if (this.requestedMode === 'memory') return [];
    if (this.isSharedDbEnabled && pgRepository.isEnabled) {
      return await pgRepository.fetchDeltaSince(sinceIso, limit);
    }
    if (this.supabaseRestEnabled && this.url && this.serviceRoleKey) {
      try {
        const resp = await fetch(
          `${this.url}/rest/v1/nyayaflow_records?select=record_id,record_type,payload,updated_at&updated_at=gt.${encodeURIComponent(sinceIso)}&order=updated_at.asc&limit=${limit}`,
          {
            signal: AbortSignal.timeout(5000),
            headers: this.buildSupabaseHeaders(),
          }
        );
        if (resp.ok) {
          const rows = (await resp.json()) as PersistedRow[];
          return Array.isArray(rows) ? rows : [];
        }
      } catch {
        return [];
      }
    }
    return [];
  }

  public async fetchGrievanceRelated(grievanceId: string): Promise<PersistedRow[]> {
    if (this.requestedMode === 'memory' || !grievanceId) return [];
    if (this.isSharedDbEnabled && pgRepository.isEnabled) {
      return await pgRepository.fetchGrievanceRelated(grievanceId);
    }
    if (this.supabaseRestEnabled && this.url && this.serviceRoleKey) {
      try {
        const resp = await fetch(
          `${this.url}/rest/v1/nyayaflow_records?select=record_id,record_type,payload,updated_at&record_type=in.(approval,audit_log,outbox,evidence_photo)&payload->>grievance_id=eq.${encodeURIComponent(grievanceId)}&order=updated_at.desc&limit=200`,
          {
            signal: AbortSignal.timeout(5000),
            headers: this.buildSupabaseHeaders(),
          }
        );
        if (resp.ok) {
          const rows = (await resp.json()) as PersistedRow[];
          return Array.isArray(rows) ? rows : [];
        }
      } catch {
        return [];
      }
    }
    return [];
  }

  public async hasAnyPersistedGrievances(): Promise<boolean> {
    if (this.requestedMode === 'memory') return false;
    if (this.isSharedDbEnabled && pgRepository.isEnabled) {
      return await pgRepository.hasAnyPersistedGrievances();
    }
    if (this.supabaseRestEnabled && this.url && this.serviceRoleKey) {
      try {
        const resp = await fetch(
          `${this.url}/rest/v1/nyayaflow_records?select=record_id&record_type=eq.grievance&limit=1`,
          {
            signal: AbortSignal.timeout(4000),
            headers: this.buildSupabaseHeaders(),
          }
        );
        if (resp.ok) {
          const rows = (await resp.json()) as { record_id: string }[];
          return Array.isArray(rows) && rows.length > 0;
        }
      } catch {
        return false;
      }
    }
    return false;
  }

  public async syncHistoryToSupabase(
    history: CaseHistory[],
    getVector: (grievanceId: string) => number[] | undefined
  ): Promise<{ synced: number; with_vectors: number; error?: string }> {
    if (!this.url || !this.serviceRoleKey) {
      return {
        synced: 0,
        with_vectors: 0,
        error: 'Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.',
      };
    }

    let synced = 0;
    let withVectors = 0;
    const chunkSize = 100;

    for (let i = 0; i < history.length; i += chunkSize) {
      const chunk = history.slice(i, i + chunkSize).map((h) => {
        const vec = getVector(`hist:${h.grievance_id}`);
        const validPgVec = vec && vec.length === 1536 ? `[${vec.join(',')}]` : null;
        if (validPgVec) withVectors += 1;
        return {
          grievance_id: h.grievance_id,
          complaint_text: h.complaint_text,
          category_id: h.category_id,
          category: h.category,
          subcategory: h.subcategory,
          department_id: h.department_id,
          broad_location_taluka: h.broad_location_taluka,
          broad_location_locality: h.broad_location_locality,
          submission_date: h.submission_date,
          resolution_date: h.resolution_date,
          status: h.status,
          resolution_text: h.resolution_text,
          citizen_feedback: h.citizen_feedback,
          priority: h.priority,
          sla_days: h.sla_days,
          sensitive: h.sensitive,
          identity_hiding: h.identity_hiding,
          resolution_actor: h.resolution_actor,
          ai_auto_closed: h.ai_auto_closed,
          data_origin: h.data_origin,
          resolution_hours: h.resolution_hours,
          ...(validPgVec ? { embedding: validPgVec } : {}),
        };
      });

      const resp = await fetch(
        `${this.url}/rest/v1/nyayaflow_case_history?on_conflict=grievance_id`,
        {
          method: 'POST',
          headers: this.buildSupabaseHeaders({
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          }),
          body: JSON.stringify(chunk),
        }
      );
      if (!resp.ok) {
        return {
          synced,
          with_vectors: withVectors,
          error: `Supabase history upsert failed at batch ${i / chunkSize + 1} (HTTP ${resp.status}). Ensure migration 0001_nyayaflow_records.sql is applied.`,
        };
      }
      synced += chunk.length;
    }

    return { synced, with_vectors: withVectors };
  }

  public async fetchRecordById<T>(recordId: string): Promise<T | null> {
    if (this.isSharedDbEnabled && pgRepository.isEnabled) {
      const pgRec = await pgRepository.fetchRecordById<T>(recordId);
      if (pgRec) return pgRec;
    }
    if (this.supabaseRestEnabled && this.url && this.serviceRoleKey) {
      try {
        const resp = await fetch(
          `${this.url}/rest/v1/nyayaflow_records?record_id=eq.${encodeURIComponent(recordId)}&select=payload&limit=1`,
          {
            signal: AbortSignal.timeout(4000),
            headers: this.buildSupabaseHeaders(),
          }
        );
        if (resp.ok) {
          const rows = (await resp.json()) as { payload?: T }[];
          if (rows[0]?.payload) return rows[0].payload;
        }
      } catch {
        // Fall through to local SQLite
      }
    }
    if (this.sqliteDb) {
      try {
        const rows = this.sqliteDb
          .prepare('SELECT payload FROM nyayaflow_records WHERE record_id = ? LIMIT 1')
          .all(recordId) as { payload: string }[];
        if (rows[0]?.payload) {
          return JSON.parse(rows[0].payload) as T;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  public async fetchGrievanceByTraceId(traceId: string): Promise<Grievance | null> {
    if (this.isSharedDbEnabled && pgRepository.isEnabled) {
      const pgTicket = await pgRepository.fetchTicketByTraceId(traceId);
      if (pgTicket) return pgTicket;
    }
    if (this.supabaseRestEnabled && this.url && this.serviceRoleKey) {
      try {
        const resp = await fetch(
          `${this.url}/rest/v1/nyayaflow_records?record_type=eq.grievance&payload->>trace_id=eq.${encodeURIComponent(traceId)}&select=payload&limit=1`,
          {
            signal: AbortSignal.timeout(4000),
            headers: this.buildSupabaseHeaders(),
          }
        );
        if (resp.ok) {
          const rows = (await resp.json()) as { payload?: Grievance }[];
          if (rows[0]?.payload) return rows[0].payload;
        }
      } catch {
        // Fall through to local SQLite
      }
    }
    if (this.sqliteDb) {
      try {
        const rows = this.sqliteDb
          .prepare(
            "SELECT payload FROM nyayaflow_records WHERE record_type = 'grievance' AND json_extract(payload, '$.trace_id') = ? LIMIT 1"
          )
          .all(traceId) as { payload: string }[];
        if (rows[0]?.payload) {
          return JSON.parse(rows[0].payload) as Grievance;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  public close(): void {
    try {
      this.syncWorker.stopSyncOnly();
      if (this.pendingIpcRows.length > 0) {
        this.flushPendingIpcBatch();
      }
      this.sqliteDb?.close?.();
      this.sqliteDb = null;
    } catch {
      // Ignore close errors
    }
  }
}

export const persistence = new NyayaFlowPersistence();
