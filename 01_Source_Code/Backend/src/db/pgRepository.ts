import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import type {
  ApprovalRequest,
  CategoryMaster,
  Grievance,
  OutboxMessage,
  PersistedUserAccount,
} from '../../../Other_Files/shared/types.ts';
import type { PersistedRecordType, PersistedRow } from './persistence.ts';

export interface PolicySnapshotRow {
  config_version: number;
  categories: CategoryMaster[];
  updated_at: string;
}

export interface AtomicApprovalRow {
  approval_id: string;
  grievance_id: string;
  status: string;
  consumed_at: string | null;
}

export interface RecentTalukaVectorMatch {
  ticket_id: string;
  taluka_id: string;
  locality: string;
  category_id: string | null;
  normalized_english_query: string;
  created_at: string;
  similarity: number;
}

export interface PersistBatchInputRow {
  record_id: string;
  record_type: PersistedRecordType;
  payload: Record<string, unknown>;
  updated_at: string;
}

export type ProductionDbProvider =
  | 'supabase-pooler-tx'
  | 'supabase-pooler-session'
  | 'supabase-direct'
  | 'cloudsql-socket'
  | 'cloudsql-tcp'
  | 'pgbouncer'
  | 'postgres'
  | 'supabase-rest'
  | 'none';

export interface ProductionDbConfig {
  hasSharedDb: boolean;
  hasPgPool: boolean;
  hasSupabaseRest: boolean;
  sourceEnvKey: 'PGBOUNCER_URL' | 'DATABASE_URL' | 'SUPABASE_DB_URL' | 'SUPABASE_URL' | null;
  provider: ProductionDbProvider;
  pgbouncerTxMode: boolean;
  sslMode: 'disabled' | 'verified' | 'unverified-tls';
  socketPath: string | null;
  hostLabel: string | null;
  port: number | null;
  database: string | null;
  poolMax: number;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  poolConfig: PoolConfig | null;
  error: string | null;
}

function parseSslOption(
  connUrl: URL | null,
  isUnixSocket: boolean,
  hostLower: string,
  env: NodeJS.ProcessEnv
): { sslMode: ProductionDbConfig['sslMode']; ssl: PoolConfig['ssl'] } {
  const pgSslEnv = (env.PG_SSL || '').trim().toLowerCase();
  const sslParam = (connUrl?.searchParams.get('sslmode') || '').trim().toLowerCase();

  if (
    isUnixSocket ||
    pgSslEnv === 'false' ||
    pgSslEnv === 'disable' ||
    pgSslEnv === '0' ||
    sslParam === 'disable'
  ) {
    return { sslMode: 'disabled', ssl: false };
  }

  const isLocalHost =
    hostLower === 'localhost' ||
    hostLower === '127.0.0.1' ||
    hostLower === '::1' ||
    hostLower === 'postgres' ||
    hostLower === 'pgbouncer';

  const forceSsl =
    pgSslEnv === 'true' ||
    pgSslEnv === 'require' ||
    sslParam === 'require' ||
    sslParam === 'verify-ca' ||
    sslParam === 'verify-full' ||
    sslParam === 'no-verify' ||
    hostLower.includes('supabase.co') ||
    hostLower.includes('supabase.com') ||
    hostLower.includes('rlwy.net') ||
    hostLower.includes('railway.app') ||
    hostLower.includes('neon.tech') ||
    hostLower.includes('render.com') ||
    hostLower.includes('cloudsql') ||
    !isLocalHost;

  if (!forceSsl) {
    return { sslMode: 'disabled', ssl: false };
  }

  const ca = env.PG_SSL_CA?.trim().replace(/\\n/g, '\n');
  const verifyStrict =
    Boolean(ca) ||
    env.PG_SSL_REJECT_UNAUTHORIZED === 'true' ||
    sslParam === 'verify-ca' ||
    sslParam === 'verify-full';

  if (verifyStrict) {
    return {
      sslMode: 'verified',
      ssl: {
        rejectUnauthorized: true,
        ...(ca ? { ca } : {}),
      },
    };
  }

  return {
    sslMode: 'unverified-tls',
    ssl: { rejectUnauthorized: false },
  };
}

function parseConnectionUrlSafely(raw: string): {
  parsed: URL | null;
  socketPath: string | null;
  user: string | undefined;
  password: string | undefined;
  database: string | undefined;
  host: string | undefined;
  port: number | null;
  error: string | null;
} {
  // Support PostgreSQL Unix socket URIs like postgresql://user:pass@/dbname?host=/cloudsql/proj:reg:inst
  const trimmed = raw.trim();
  if (!/^postgres(ql)?:\/\//i.test(trimmed)) {
    return {
      parsed: null,
      socketPath: null,
      user: undefined,
      password: undefined,
      database: undefined,
      host: undefined,
      port: null,
      error: 'Database URL must start with postgres:// or postgresql://.',
    };
  }

  // WHATWG URL fails on empty authority before ?host=/cloudsql/... on some Node builds; normalize placeholder host
  const emptyHostMatch = trimmed.match(/^(postgres(?:ql)?:\/\/[^@/]*@)\/([^?]*)(.*)$/i);
  const candidate = emptyHostMatch
    ? `${emptyHostMatch[1]}localhost/${emptyHostMatch[2]}${emptyHostMatch[3]}`
    : trimmed;

  try {
    const parsed = new URL(candidate);
    const hostParam = parsed.searchParams.get('host')?.trim() || '';
    const isSocket = hostParam.startsWith('/') || parsed.hostname.startsWith('/cloudsql/');
    const socketPath = isSocket ? hostParam || parsed.hostname : null;
    const host = socketPath ? socketPath : emptyHostMatch ? undefined : parsed.hostname || undefined;
    const port = !socketPath && parsed.port ? Number(parsed.port) : !socketPath ? 5432 : null;
    const database = parsed.pathname.replace(/^\/+/, '') || undefined;
    const user = parsed.username ? decodeURIComponent(parsed.username) : undefined;
    const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;

    if (!socketPath && !host) {
      return {
        parsed: null,
        socketPath: null,
        user: undefined,
        password: undefined,
        database: undefined,
        host: undefined,
        port: null,
        error: 'Database URL is missing a hostname or Unix socket host parameter.',
      };
    }

    if (!socketPath && (port === null || !Number.isFinite(port) || port < 1 || port > 65535)) {
      return {
        parsed: null,
        socketPath: null,
        user: undefined,
        password: undefined,
        database: undefined,
        host: undefined,
        port: null,
        error: 'Database URL specifies an invalid TCP port.',
      };
    }

    return {
      parsed,
      socketPath,
      user,
      password,
      database,
      host,
      port,
      error: null,
    };
  } catch {
    return {
      parsed: null,
      socketPath: null,
      user: undefined,
      password: undefined,
      database: undefined,
      host: undefined,
      port: null,
      error: 'Database URL could not be parsed (check URL-encoding of special characters in password).',
    };
  }
}

/**
 * Pure, credential-safe resolver for Supabase (Direct / Session / Transaction Pooler),
 * Google Cloud SQL (Unix socket / TCP), and PgBouncer / PostgreSQL pooling.
 */
export function resolveProductionDbConfig(env: NodeJS.ProcessEnv = process.env): ProductionDbConfig {
  const activeWorkers = Math.max(1, Number(env.NYAYAFLOW_ACTIVE_WORKERS || 1));
  const defaultMax = activeWorkers > 1 ? 6 : 12;
  const poolMax = Math.max(1, Math.min(100, Number(env.PG_POOL_MAX) || defaultMax));
  const statementTimeoutMs = Math.max(1000, Math.min(120_000, Number(env.PG_STATEMENT_TIMEOUT_MS) || 12_000));
  const lockTimeoutMs = Math.max(500, Math.min(30_000, Number(env.PG_LOCK_TIMEOUT_MS) || 5_000));

  const sourceEnvKey: ProductionDbConfig['sourceEnvKey'] = env.PGBOUNCER_URL?.trim()
    ? 'PGBOUNCER_URL'
    : env.DATABASE_URL?.trim()
    ? 'DATABASE_URL'
    : env.SUPABASE_DB_URL?.trim()
    ? 'SUPABASE_DB_URL'
    : env.SUPABASE_URL?.trim() && env.SUPABASE_SERVICE_ROLE_KEY?.trim()
    ? 'SUPABASE_URL'
    : null;

  const hasSupabaseRest = Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_SERVICE_ROLE_KEY?.trim());
  const rawConn = (env.PGBOUNCER_URL || env.DATABASE_URL || env.SUPABASE_DB_URL || '').trim();

  if (!rawConn) {
    return {
      hasSharedDb: hasSupabaseRest,
      hasPgPool: false,
      hasSupabaseRest,
      sourceEnvKey: hasSupabaseRest ? 'SUPABASE_URL' : null,
      provider: hasSupabaseRest ? 'supabase-rest' : 'none',
      pgbouncerTxMode: false,
      sslMode: hasSupabaseRest ? 'verified' : 'disabled',
      socketPath: null,
      hostLabel: hasSupabaseRest ? 'supabase-rest' : null,
      port: hasSupabaseRest ? 443 : null,
      database: null,
      poolMax,
      statementTimeoutMs,
      lockTimeoutMs,
      poolConfig: null,
      error: null,
    };
  }

  const info = parseConnectionUrlSafely(rawConn);
  if (info.error || !info.parsed) {
    return {
      hasSharedDb: hasSupabaseRest,
      hasPgPool: false,
      hasSupabaseRest,
      sourceEnvKey,
      provider: 'none',
      pgbouncerTxMode: false,
      sslMode: 'disabled',
      socketPath: null,
      hostLabel: null,
      port: null,
      database: null,
      poolMax,
      statementTimeoutMs,
      lockTimeoutMs,
      poolConfig: null,
      error: info.error || 'Invalid database URL.',
    };
  }

  const hostLower = (info.host || '').toLowerCase();
  const isSocket = Boolean(info.socketPath);
  const pgbouncerParam = (info.parsed.searchParams.get('pgbouncer') || '').toLowerCase() === 'true';
  const isSupabasePooler = hostLower.includes('pooler.supabase.com');
  const isSupabaseDirect = hostLower.endsWith('.supabase.co') || hostLower.endsWith('.supabase.com');
  const isCloudSqlSocket = isSocket && hostLower.startsWith('/cloudsql/');
  const isCloudSqlTcp = !isSocket && (hostLower.includes('cloudsql') || Boolean(env.INSTANCE_UNIX_SOCKET));

  const pgbouncerTxMode =
    sourceEnvKey === 'PGBOUNCER_URL' ||
    pgbouncerParam ||
    info.port === 6543 ||
    (isSupabasePooler && info.port === 6543);

  let provider: ProductionDbProvider = 'postgres';
  if (isCloudSqlSocket) {
    provider = 'cloudsql-socket';
  } else if (isSupabasePooler && pgbouncerTxMode) {
    provider = 'supabase-pooler-tx';
  } else if (isSupabasePooler) {
    provider = 'supabase-pooler-session';
  } else if (isSupabaseDirect) {
    provider = 'supabase-direct';
  } else if (isCloudSqlTcp) {
    provider = 'cloudsql-tcp';
  } else if (pgbouncerTxMode) {
    provider = 'pgbouncer';
  }

  const { sslMode, ssl } = parseSslOption(info.parsed, isSocket, hostLower, env);

  // CRITICAL: Strip statement_timeout from startup options on PgBouncer/Supavisor transaction mode (:6543),
  // because transaction poolers reject unknown startup parameters; apply SET LOCAL inside transactions instead.
  const poolConfig: PoolConfig = isSocket
    ? {
        host: info.socketPath!,
        database: info.database,
        user: info.user,
        password: info.password,
        max: poolMax,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        query_timeout: statementTimeoutMs,
        allowExitOnIdle: true,
        ssl: false,
      }
    : {
        connectionString: rawConn,
        max: poolMax,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        query_timeout: statementTimeoutMs,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10_000,
        allowExitOnIdle: true,
        ssl,
        ...(!pgbouncerTxMode ? { statement_timeout: statementTimeoutMs } : {}),
      };

  return {
    hasSharedDb: true,
    hasPgPool: true,
    hasSupabaseRest,
    sourceEnvKey,
    provider,
    pgbouncerTxMode,
    sslMode,
    socketPath: info.socketPath,
    hostLabel: info.socketPath || info.host || null,
    port: info.port,
    database: info.database || null,
    poolMax,
    statementTimeoutMs,
    lockTimeoutMs,
    poolConfig,
    error: null,
  };
}

export function formatDbConfigSummary(cfg: ProductionDbConfig): string {
  if (cfg.error) {
    return `error=${cfg.error} (source=${cfg.sourceEnvKey ?? 'none'})`;
  }
  if (!cfg.hasSharedDb) {
    return 'provider=local-sqlite-or-memory (no shared DB env configured)';
  }
  return [
    `provider=${cfg.provider}`,
    `source=${cfg.sourceEnvKey}`,
    `txPooler=${cfg.pgbouncerTxMode ? 'on' : 'off'}`,
    `ssl=${cfg.sslMode}`,
    `poolMax=${cfg.poolMax}`,
    `stmtTimeoutMs=${cfg.statementTimeoutMs}`,
    `lockTimeoutMs=${cfg.lockTimeoutMs}`,
  ].join(' ');
}

const TRANSIENT_PG_CODES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '08001', // sqlclient_unable_to_establish_sqlconnection
  '08006', // connection_failure
  '53300', // too_many_connections
]);

function isTransientDbError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  if (e.code && TRANSIENT_PG_CODES.has(e.code)) return true;
  const msg = e.message || '';
  return /ECONNRESET|ETIMEDOUT|EPIPE|Connection terminated|timeout/i.test(msg);
}

export function deduplicateBatchRows(rows: PersistBatchInputRow[]): PersistBatchInputRow[] {
  const map = new Map<string, PersistBatchInputRow>();
  for (const row of rows) {
    const prev = map.get(row.record_id);
    if (!prev) {
      map.set(row.record_id, row);
      continue;
    }
    const forum = row.record_type === 'runtime_config' && row.record_id.startsWith('FRM-');
    if (row.record_type === 'grievance' || forum) {
      const prevVer = Number((prev.payload as { case_version?: unknown }).case_version ?? 0);
      const nextVer = Number((row.payload as { case_version?: unknown }).case_version ?? 0);
      if (nextVer > prevVer || (nextVer === prevVer && (!forum || row.updated_at >= prev.updated_at))) {
        map.set(row.record_id, row);
      }
    } else if (row.updated_at >= prev.updated_at) {
      map.set(row.record_id, row);
    }
  }
  return Array.from(map.values());
}

export class PgRepository {
  private pool: Pool | null = null;
  private readonly dbConfig: ProductionDbConfig;
  private readonly autoMigrate: boolean;
  private schemaReady = false;
  private lastReadyCheckFailMs = 0;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const isTestRunner =
      Boolean(env.NODE_TEST_CONTEXT) ||
      env.NODE_ENV === 'test' ||
      process.argv.some((a) => a.includes('--test'));
    const local = /^(sqlite|memory|disabled)$/i.test(env.NYAYAFLOW_PERSISTENCE?.trim() ?? '');
    this.dbConfig = isTestRunner || local
      ? resolveProductionDbConfig({})
      : resolveProductionDbConfig(env);
    this.autoMigrate = env.NYAYAFLOW_AUTO_MIGRATE !== 'false';

    if (this.dbConfig.poolConfig) {
      this.pool = new Pool(this.dbConfig.poolConfig);
      this.pool.on('error', (err) => {
        console.warn(`[PgRepository] Idle pool client notice: ${err.message}`);
      });
    } else if (this.dbConfig.error && !isTestRunner) {
      console.error(`[PgRepository] ${formatDbConfigSummary(this.dbConfig)}`);
    }
  }

  public get isEnabled(): boolean {
    return this.pool !== null;
  }

  public get config(): ProductionDbConfig {
    return this.dbConfig;
  }

  private async applyTxTimeouts(client: PoolClient): Promise<void> {
    // Strictly validated integers — safe across PgBouncer/Supavisor transaction pooling
    await client.query(`SET LOCAL lock_timeout = '${this.dbConfig.lockTimeoutMs}ms'`);
    await client.query(`SET LOCAL statement_timeout = '${this.dbConfig.statementTimeoutMs}ms'`);
  }

  public async verifyConnection(): Promise<{
    ok: boolean;
    provider: ProductionDbProvider;
    txPooler: boolean;
    isolationLevel: string | null;
    latencyMs: number;
    error?: string;
  }> {
    if (!this.pool) {
      return {
        ok: false,
        provider: this.dbConfig.provider,
        txPooler: this.dbConfig.pgbouncerTxMode,
        isolationLevel: null,
        latencyMs: 0,
        error: this.dbConfig.error || 'PostgreSQL pool is not configured.',
      };
    }
    const t0 = performance.now();
    try {
      const res = await this.pool.query<{ iso: string }>(
        `SELECT current_setting('transaction_isolation') AS iso`
      );
      return {
        ok: true,
        provider: this.dbConfig.provider,
        txPooler: this.dbConfig.pgbouncerTxMode,
        isolationLevel: res.rows[0]?.iso ?? null,
        latencyMs: Number((performance.now() - t0).toFixed(1)),
      };
    } catch (err) {
      return {
        ok: false,
        provider: this.dbConfig.provider,
        txPooler: this.dbConfig.pgbouncerTxMode,
        isolationLevel: null,
        latencyMs: Number((performance.now() - t0).toFixed(1)),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async withTransientRetry<T>(operation: () => Promise<T>, maxAttempts = 3): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await operation();
      } catch (err) {
        lastError = err;
        if (!isTransientDbError(err) || attempt === maxAttempts) {
          throw err;
        }
        const baseDelay = 100 * 2 ** (attempt - 1);
        const jitter = Math.floor(Math.random() * 60);
        await new Promise((r) => setTimeout(r, baseDelay + jitter));
      }
    }
    throw lastError;
  }

  public async ensureReady(): Promise<boolean> {
    if (!this.pool) return false;
    if (this.schemaReady) return true;
    if (Date.now() - this.lastReadyCheckFailMs < 5000) return false;

    try {
      await this.pool.query('SELECT 1');

      if (this.autoMigrate && process.env.NYAYAFLOW_PRIMARY_WORKER !== 'false') {
        const check = await this.pool.query<{
          records_tbl: string | null;
          grievances_tbl: string | null;
          users_tbl: string | null;
          leases_tbl: string | null;
          submission_index: string | null;
          sync_index: string | null;
        }>(
          `SELECT
            to_regclass('public.nyayaflow_records')::text AS records_tbl,
            to_regclass('public.nyayaflow_grievances')::text AS grievances_tbl,
            to_regclass('public.nyayaflow_users')::text AS users_tbl,
            to_regclass('public.nyayaflow_leases')::text AS leases_tbl,
            to_regclass('public.nyayaflow_submission_key')::text AS submission_index,
            to_regclass('public.nyayaflow_sync_xid')::text AS sync_index`
        );
        const row = check.rows[0];
        if (!row?.records_tbl || !row?.grievances_tbl || !row?.users_tbl || !row?.leases_tbl ||
            !row?.submission_index || !row?.sync_index) {
          await this.runBootstrapMigrations(Boolean(row?.records_tbl && row?.grievances_tbl && row?.users_tbl));
        }
      }

      this.schemaReady = true;
      return true;
    } catch (err) {
      this.lastReadyCheckFailMs = Date.now();
      console.warn(
        `[PgRepository] PostgreSQL readiness check failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return false;
    }
  }

  private async runBootstrapMigrations(onlyReliabilityUpgrade = false): Promise<void> {
    if (!this.pool) return;
    const bootstrapPath = path.resolve(process.cwd(), 'Database', 'supabase', 'bootstrap_all.sql');
    const migrationFiles = onlyReliabilityUpgrade
      ? [path.resolve(process.cwd(), 'Database', 'supabase', 'migrations', '0003_multi_replica_reliability.sql')].filter(
          (p) => fs.existsSync(p)
        )
      : fs.existsSync(bootstrapPath)
      ? [bootstrapPath]
      : [
          path.resolve(process.cwd(), 'Database', 'supabase', 'migrations', '0001_nyayaflow_records.sql'),
          path.resolve(process.cwd(), 'Database', 'supabase', 'migrations', '0002_district_scale.sql'),
          path.resolve(process.cwd(), 'Database', 'supabase', 'migrations', '0003_multi_replica_reliability.sql'),
        ].filter((p) => fs.existsSync(p));

    for (const name of ['0004_workflow.sql', '0005_replica_sync.sql']) {
      migrationFiles.push(path.resolve(process.cwd(), 'Database', 'supabase', 'migrations', name));
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Transaction-scoped advisory lock works safely across PgBouncer transaction pooling (:6543)
      await client.query('SELECT pg_advisory_xact_lock(94827101)');
      for (const filePath of migrationFiles) {
        const sql = fs.readFileSync(filePath, 'utf-8');
        await client.query(sql);
      }
      await client.query('COMMIT');
      console.log(
        '[PgRepository] Supabase/PostgreSQL schema, pgvector RPCs, leases & RLS verified.'
      );
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async upsertGrievancesOnClient(
    client: PoolClient,
    grievances: Grievance[],
    embeddings?: Map<string, number[]>
  ): Promise<void> {
    if (grievances.length === 0) return;
    const colsPerRow = 18;
    const chunkSize = 200; // 3,600 params per batch — safely below PostgreSQL 65,535 limit

    for (let start = 0; start < grievances.length; start += chunkSize) {
      const slice = grievances.slice(start, start + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];

      for (let i = 0; i < slice.length; i += 1) {
        const g = slice[i];
        const base = i * colsPerRow;
        placeholders.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, $${base + 15}, $${base + 16}, $${base + 17}::vector, COALESCE(NULLIF($${base + 18}, '')::timestamptz, now()))`
        );
        const emb = embeddings?.get(g.id);
        const embLiteral =
          emb && emb.length > 0
            ? `[${emb.map((n) => (Number.isFinite(n) ? Number(n.toFixed(6)) : 0)).join(',')}]`
            : null;
        values.push(
          g.id,
          g.trace_id,
          g.citizen_session_id,
          g.taluka || 'Unspecified',
          g.locality || 'Unspecified',
          g.category_id,
          g.department_id || 'UNASSIGNED',
          g.status,
          g.priority_band,
          g.priority_score,
          g.sensitive,
          g.identity_hiding,
          g.policy_decision,
          g.policy_rule_id,
          g.normalized_english_query,
          JSON.stringify(g),
          embLiteral,
          g.submitted_at || ''
        );
      }

      await client.query(
        `INSERT INTO public.nyayaflow_grievances (
          ticket_id, trace_id, citizen_session_id, taluka_id, locality, category_id,
          department_id, status, priority_band, priority_score, sensitive, identity_hiding,
          policy_decision, policy_rule_id, normalized_english_query, payload, embedding, created_at
        ) VALUES ${placeholders.join(', ')}
        ON CONFLICT (ticket_id, created_at) DO UPDATE SET
          department_id = EXCLUDED.department_id,
          status = EXCLUDED.status,
          priority_band = EXCLUDED.priority_band,
          priority_score = EXCLUDED.priority_score,
          sensitive = EXCLUDED.sensitive,
          identity_hiding = EXCLUDED.identity_hiding,
          policy_decision = EXCLUDED.policy_decision,
          policy_rule_id = EXCLUDED.policy_rule_id,
          payload = EXCLUDED.payload,
          embedding = COALESCE(EXCLUDED.embedding, public.nyayaflow_grievances.embedding),
          updated_at = NOW()
        WHERE COALESCE((public.nyayaflow_grievances.payload->>'case_version')::int, 0)
           <= COALESCE((EXCLUDED.payload->>'case_version')::int, 0)`,
        values
      );
    }
  }

  private async upsertRecordsOnClient(
    client: PoolClient,
    rows: PersistBatchInputRow[]
  ): Promise<void> {
    if (rows.length === 0) return;
    const chunkSize = 200;
    for (let start = 0; start < rows.length; start += chunkSize) {
      const slice = rows.slice(start, start + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      for (let i = 0; i < slice.length; i += 1) {
        const r = slice[i];
        const base = i * 4;
        placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}::jsonb, $${base + 4}::timestamptz)`);
        values.push(r.record_id, r.record_type, JSON.stringify(r.payload), r.updated_at);
      }

      await client.query(
        `INSERT INTO public.nyayaflow_records (record_id, record_type, payload, updated_at)
         VALUES ${placeholders.join(', ')}
         ON CONFLICT (record_id) DO UPDATE SET
           record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           updated_at = GREATEST(public.nyayaflow_records.updated_at, EXCLUDED.updated_at)
         WHERE CASE
           WHEN EXCLUDED.record_type = 'grievance'
             THEN COALESCE((public.nyayaflow_records.payload->>'case_version')::int, 0)
               <= COALESCE((EXCLUDED.payload->>'case_version')::int, 0)
           WHEN EXCLUDED.record_type = 'runtime_config' AND EXCLUDED.record_id LIKE 'FRM-%'
             THEN (COALESCE((EXCLUDED.payload->>'case_version')::int, 0), EXCLUDED.updated_at)
               >= (COALESCE((public.nyayaflow_records.payload->>'case_version')::int, 0), public.nyayaflow_records.updated_at)
           WHEN EXCLUDED.record_type = 'approval'
             THEN NOT (
               public.nyayaflow_records.payload->>'status' IN ('APPROVED', 'REJECTED', 'CONSUMED')
               AND EXCLUDED.payload->>'status' = 'PENDING'
             )
           ELSE public.nyayaflow_records.updated_at <= EXCLUDED.updated_at
         END`,
        values
      );
    }
  }

  private async upsertApprovalsOnClient(
    client: PoolClient,
    approvals: ApprovalRequest[]
  ): Promise<void> {
    if (approvals.length === 0) return;
    for (const a of approvals) {
      const mappedStatus =
        a.status === 'APPROVED'||a.status==='CONSUMED'
          ? 'CONSUMED'
          : a.status === 'REJECTED' || a.status === 'EXPIRED'
          ? a.status
          : 'PENDING';
      await client.query(
        `INSERT INTO public.nyayaflow_approval_requests (
          approval_id, grievance_id, proposed_action, payload_hash, case_version,
          policy_version, status, approver_id, approver_role, consumed_at, expires_at, payload
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$11::timestamptz,$12::jsonb)
        ON CONFLICT (approval_id) DO UPDATE SET
          status = EXCLUDED.status,
          approver_id = COALESCE(EXCLUDED.approver_id, public.nyayaflow_approval_requests.approver_id),
          approver_role = COALESCE(EXCLUDED.approver_role, public.nyayaflow_approval_requests.approver_role),
          consumed_at = COALESCE(EXCLUDED.consumed_at, public.nyayaflow_approval_requests.consumed_at),
          payload = EXCLUDED.payload
        WHERE NOT (
          public.nyayaflow_approval_requests.status IN ('CONSUMED', 'REJECTED', 'EXPIRED')
          AND EXCLUDED.status = 'PENDING'
        )`,
        [
          a.approval_id,
          a.grievance_id,
          a.proposed_action,
          a.payload_hash,
          a.case_version,
          a.policy_version,
          mappedStatus,
          a.approver_id,
          a.approver_role,
          a.consumed_at,
          a.expires_at,
          JSON.stringify(a),
        ]
      );
    }
  }

  /**
   * Single atomic transactional commit across all NyayaFlow record tables,
   * with monotonic case_version fencing and bounded transient retry.
   */
  public async commitRecordsBatch(
    rawRows: PersistBatchInputRow[],
    options?: {
      embeddings?: Map<string, number[]>;
      replaceCategories?: CategoryMaster[];
      expectedCase?:{id:string;version:number};
      expectedVersions?:Map<string,number>;
      inserts?:Set<string>;
    }
  ): Promise<number> {
    if (!this.pool || (rawRows.length === 0 && !options?.replaceCategories)) return 0;
    const rows = deduplicateBatchRows(rawRows);

    return this.withTransientRetry(async () => {
      const client = await this.pool!.connect();
      try {
        await client.query('BEGIN');
        await this.applyTxTimeouts(client);

        const snapshot=rows.find(r=>r.record_id==='CFG:snapshot')?.payload.snapshot as {version:number}|undefined;
        const cases=rows.filter(r=>r.record_type==='grievance').map(r=>r.payload as unknown as Grievance);
        if(snapshot||cases.length||options?.expectedVersions?.size||options?.expectedCase){
          // Activation is exclusive; regular writers share the fence and lock only their case.
          await client.query(snapshot?'SELECT pg_advisory_xact_lock(94827102)':'SELECT pg_advisory_xact_lock_shared(94827102)');
          const current=await client.query(`SELECT payload->'snapshot'->>'version' AS version FROM public.nyayaflow_records WHERE record_id='CFG:snapshot'`);
          const active=Number(current.rows[0]?.version??1);
          if(snapshot){
            if(active+1!==snapshot.version)throw Error('Policy already changed; refresh the active version');
            const open=await client.query(`SELECT record_id,payload->>'case_version' AS version FROM public.nyayaflow_records WHERE record_type='grievance' AND payload->>'status'<>'RESOLVED' AND payload->>'category_id' IS NOT NULL`);
            const expected=new Map(cases.map(g=>[g.id,g.case_version-1]));
            if(open.rows.length!==expected.size||open.rows.some(r=>expected.get(r.record_id)!==Number(r.version)))throw Error('Open cases changed; refresh the migration preview');
          }else if(cases.some(g=>g.category_id&&g.status!=='RESOLVED'&&g.workflow&&g.workflow.version!==active))throw Error('Policy changed; refresh before writing');
          const versions=new Map(options?.expectedVersions);
          if(options?.expectedCase)versions.set(options.expectedCase.id,options.expectedCase.version);
          if(versions.size){
            const prior=await client.query(`SELECT record_id,COALESCE(payload->>'case_version','0') AS version FROM public.nyayaflow_records WHERE record_id=ANY($1::text[]) ORDER BY record_id FOR UPDATE`,[[...versions.keys()]]);
            if(prior.rows.length!==versions.size||prior.rows.some(r=>Number(r.version)!==versions.get(r.record_id)))throw Error('Concurrent case update; refresh before writing');
          }
        }
        if (options?.replaceCategories) {
          await client.query(
            `DELETE FROM public.nyayaflow_records WHERE record_type = 'category_master'`
          );
          const nowIso = new Date().toISOString();
          const catRows: PersistBatchInputRow[] = options.replaceCategories.map((c) => ({
            record_id: `CAT:${c.category_id}`,
            record_type: 'category_master',
            payload: c as unknown as Record<string, unknown>,
            updated_at: nowIso,
          }));
          await this.upsertRecordsOnClient(client, catRows);
        }

        if (rows.length > 0) {
          const updates=[];
          for(const row of rows){
            if (options?.inserts?.has(row.record_id)) {
              const inserted = await client.query(
                `INSERT INTO public.nyayaflow_records(record_id,record_type,payload,updated_at)
                 VALUES($1,$2,$3::jsonb,$4::timestamptz) ON CONFLICT (record_id) DO NOTHING`,
                [row.record_id, row.record_type, JSON.stringify(row.payload), row.updated_at]
              );
              if (inserted.rowCount === 0) throw new Error('Concurrent case update; duplicate ID');
            } else updates.push(row);
          }
          if(updates.length)await this.upsertRecordsOnClient(client, updates);

          const grievances: Grievance[] = [];
          const approvals: ApprovalRequest[] = [];
          for (const r of rows) {
            if (r.record_type === 'grievance') {
              grievances.push(r.payload as unknown as Grievance);
            } else if (r.record_type === 'approval') {
              approvals.push(r.payload as unknown as ApprovalRequest);
            }
          }

          if (grievances.length > 0) {
            await this.upsertGrievancesOnClient(client, grievances, options?.embeddings);
          }
          if (approvals.length > 0) {
            await this.upsertApprovalsOnClient(client, approvals);
          }
        }

        await client.query('COMMIT');
        return rows.length;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    });
  }

  /**
   * Batch multi-row parameterized upsert used by the Redis Stream flusher worker.
   */
  public async bulkInsertGrievances(
    grievances: Grievance[],
    embeddings?: Map<string, number[]>
  ): Promise<number> {
    if (!this.pool || grievances.length === 0) return 0;

    return this.withTransientRetry(async () => {
      const client = await this.pool!.connect();
      try {
        await client.query('BEGIN');
        await this.applyTxTimeouts(client);
        await this.upsertGrievancesOnClient(client, grievances, embeddings);
        const recRows: PersistBatchInputRow[] = grievances.map((g) => ({
          record_id: g.id,
          record_type: 'grievance',
          payload: g as unknown as Record<string, unknown>,
          updated_at: new Date().toISOString(),
        }));
        await this.upsertRecordsOnClient(client, recRows);
        await client.query('COMMIT');
        return grievances.length;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    });
  }

  /**
   * Atomic single-use officer approval gate across all cluster workers & replicas.
   */
  public async atomicConsumeApproval(params: {
    approval: ApprovalRequest;
    approverId: string;
    approverRole: string;
    submittedHash: string;
    currentCaseVersion: number;
    currentPolicyVersion: number;
  }): Promise<{ ok: boolean; row?: AtomicApprovalRow }> {
    if (!this.pool) return { ok: false };
    try {
      return await this.withTransientRetry(async () => {
        const client = await this.pool!.connect();
        try {
          await client.query('BEGIN');
          await this.applyTxTimeouts(client);
          await client.query(
            `INSERT INTO public.nyayaflow_approval_requests (
              approval_id, grievance_id, proposed_action, payload_hash, case_version, policy_version, status, expires_at, payload
            ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8::jsonb)
            ON CONFLICT (approval_id) DO NOTHING`,
            [
              params.approval.approval_id,
              params.approval.grievance_id,
              params.approval.proposed_action,
              params.approval.payload_hash,
              params.approval.case_version,
              params.approval.policy_version,
              params.approval.expires_at,
              JSON.stringify(params.approval),
            ]
          );

          const result = await client.query<AtomicApprovalRow>(
            `UPDATE public.nyayaflow_approval_requests
             SET status = 'CONSUMED',
                 consumed_at = NOW(),
                 approver_id = $2,
                 approver_role = $3
             WHERE approval_id = $1
               AND status = 'PENDING'
               AND payload_hash = $4
               AND case_version = $5
               AND policy_version = $6
               AND expires_at > NOW()
             RETURNING approval_id, grievance_id, status, consumed_at::text`,
            [
              params.approval.approval_id,
              params.approverId,
              params.approverRole,
              params.submittedHash,
              params.currentCaseVersion,
              params.currentPolicyVersion,
            ]
          );
          await client.query('COMMIT');
          if (result.rows.length === 0) return { ok: false };
          return { ok: true, row: result.rows[0] };
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      });
    } catch {
      return { ok: false };
    }
  }

  /**
   * Atomic officer rejection across cluster workers & replicas.
   */
  public async atomicRejectApproval(params: {
    approval: ApprovalRequest;
    approverId: string;
    approverRole: string;
  }): Promise<{ ok: boolean }> {
    if (!this.pool) return { ok: false };
    try {
      return await this.withTransientRetry(async () => {
        const client = await this.pool!.connect();
        try {
          await client.query('BEGIN');
          await this.applyTxTimeouts(client);
          await client.query(
            `INSERT INTO public.nyayaflow_approval_requests (
              approval_id, grievance_id, proposed_action, payload_hash, case_version, policy_version, status, expires_at, payload
            ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8::jsonb)
            ON CONFLICT (approval_id) DO NOTHING`,
            [
              params.approval.approval_id,
              params.approval.grievance_id,
              params.approval.proposed_action,
              params.approval.payload_hash,
              params.approval.case_version,
              params.approval.policy_version,
              params.approval.expires_at,
              JSON.stringify(params.approval),
            ]
          );

          const res = await client.query(
            `UPDATE public.nyayaflow_approval_requests
             SET status = 'REJECTED',
                 consumed_at = NOW(),
                 approver_id = $2,
                 approver_role = $3
             WHERE approval_id = $1
               AND status = 'PENDING'
             RETURNING approval_id`,
            [params.approval.approval_id, params.approverId, params.approverRole]
          );
          await client.query('COMMIT');
          return { ok: res.rows.length > 0 };
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      });
    } catch {
      return { ok: false };
    }
  }

  public async loadAllRecords(limit = 10_000): Promise<PersistedRow[]> {
    if (!this.pool) return [];
    try {
      const [configRes, opRes] = await Promise.all([
        this.pool.query<{
          record_id: string;
          record_type: PersistedRecordType;
          payload: Record<string, unknown>;
          updated_at: string;
        }>(
          `SELECT record_id, record_type, payload, updated_at::text
           FROM public.nyayaflow_records
           WHERE record_type IN ('category_master', 'runtime_config', 'user_account','grievance','approval','incident','forum_post')`
        ),
        this.pool.query<{
          record_id: string;
          record_type: PersistedRecordType;
          payload: Record<string, unknown>;
          updated_at: string;
        }>(
          `SELECT record_id, record_type, payload, updated_at::text
           FROM public.nyayaflow_records
           WHERE record_type NOT IN ('category_master', 'runtime_config', 'user_account','grievance','approval','incident','forum_post','evidence_photo')
           ORDER BY updated_at DESC
           LIMIT $1`,
          [limit]
        ),
      ]);
      return [...configRes.rows, ...opRes.rows];
    } catch (error) {
      if (process.env.NODE_ENV==='production') throw error;
      return [];
    }
  }

  public async captureSnapshot(): Promise<string> {
    if (!this.pool) throw Error('PostgreSQL pool required');
    const { rows } = await this.pool.query<{ cursor: string }>('SELECT pg_current_snapshot()::text AS cursor');
    return rows[0].cursor;
  }

  // Obtain both the changes and the next cursor in a single statement. A clock
  // or sequence watermark can skip a transaction that began early but committed
  // late. Always include the whole visible batch (a policy update may touch 800
  // records); photo bytes are loaded on demand through the evidence endpoint.
  public async changesSince(cursor: string) {
    if (!this.pool) throw Error('PostgreSQL pool required');
    const { rows } = await this.pool.query<PersistedRow & { cursor: string }>(
      `SELECT pg_current_snapshot()::text AS cursor,
              r.record_id, r.record_type, r.payload, r.updated_at::text
         FROM (VALUES (1)) AS anchor(n)
         LEFT JOIN public.nyayaflow_records r
           ON r.sync_xid >= pg_snapshot_xmin($1::pg_snapshot)
          AND NOT pg_visible_in_snapshot(r.sync_xid, $1::pg_snapshot)
          AND r.record_type <> 'evidence_photo'`,
      [cursor],
    );
    return { cursor: rows[0].cursor, rows: rows[0].record_id === null ? [] : rows };
  }

  public async fetchDeltaSince(sinceIso: string, limit = 500): Promise<PersistedRow[]> {
    if (!this.pool) return [];
    try {
      const res = await this.pool.query<{
        record_id: string;
        record_type: PersistedRecordType;
        payload: Record<string, unknown>;
        updated_at: string;
      }>(
        `SELECT record_id, record_type, payload, updated_at::text
         FROM public.nyayaflow_records
         WHERE updated_at > $1::timestamptz
         ORDER BY updated_at ASC
         LIMIT $2`,
        [sinceIso, limit]
      );
      return res.rows;
    } catch {
      return [];
    }
  }

  public async fetchRecordById<T>(recordId: string): Promise<T | null> {
    if (!this.pool || !recordId) return null;
    try {
      const res = await this.pool.query<{ payload: T }>(
        `SELECT payload
         FROM public.nyayaflow_records
         WHERE record_id = $1
         LIMIT 1`,
        [recordId]
      );
      return res.rows[0]?.payload ?? null;
    } catch {
      return null;
    }
  }

  // The outbox row itself is the durable job on shared deployments. Short row
  // locks keep replicas from claiming the same send, without holding a database
  // connection across provider requests. A crashed worker's lease expires.
  public async claimOutboxDeliveries(limit: number): Promise<OutboxMessage[]> {
    if (!this.pool) return [];
    const result = await this.pool.query<{ payload: OutboxMessage }>(`
      WITH due AS (
        SELECT record_id FROM public.nyayaflow_records
        WHERE record_type = 'outbox'
          AND payload->>'delivery_status' <> 'BLOCKED_REAL_CONTACT'
          AND (payload->'auto_delivery'->>'next_attempt_at')::timestamptz <= NOW()
          AND COALESCE((payload->'auto_delivery'->>'lease_until')::timestamptz, '-infinity') <= NOW()
        ORDER BY updated_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED
      )
      UPDATE public.nyayaflow_records AS r
      SET payload = jsonb_set(r.payload, '{auto_delivery,lease_until}', to_jsonb(NOW() + INTERVAL '90 seconds'))
      FROM due WHERE r.record_id = due.record_id
      -- The next receipt write releases this lease without moving the retry deadline.
      RETURNING r.payload #- '{auto_delivery,lease_until}' AS payload`, [limit]);
    return result.rows.map(row => row.payload);
  }

  public async fetchGrievanceRelated(grievanceId: string): Promise<PersistedRow[]> {
    if (!this.pool || !grievanceId) return [];
    try {
      const res = await this.pool.query<{
        record_id: string;
        record_type: PersistedRecordType;
        payload: Record<string, unknown>;
        updated_at: string;
      }>(
        `SELECT record_id, record_type, payload, updated_at::text
         FROM public.nyayaflow_records
         WHERE record_type IN ('approval', 'audit_log', 'outbox', 'evidence_photo')
           AND payload->>'grievance_id' = $1
         ORDER BY updated_at DESC
         LIMIT 200`,
        [grievanceId]
      );
      return res.rows;
    } catch {
      return [];
    }
  }

  public async hasAnyPersistedGrievances(): Promise<boolean> {
    if (!this.pool) return false;
    try {
      const res = await this.pool.query<{ has_any: boolean }>(
        `SELECT EXISTS (
          SELECT 1 FROM public.nyayaflow_records WHERE record_type = 'grievance' LIMIT 1
        ) AS has_any`
      );
      return Boolean(res.rows[0]?.has_any);
    } catch {
      return false;
    }
  }

  public async tryAcquireLease(
    leaseKey: string,
    holderId: string,
    ttlSeconds = 45
  ): Promise<boolean> {
    if (!this.pool) return false;
    try {
      const res = await this.pool.query<{ holder_id: string }>(
        `INSERT INTO public.nyayaflow_leases (lease_key, holder_id, expires_at, updated_at)
         VALUES ($1, $2, NOW() + ($3 || ' seconds')::interval, NOW())
         ON CONFLICT (lease_key) DO UPDATE SET
           holder_id = EXCLUDED.holder_id,
           expires_at = EXCLUDED.expires_at,
           updated_at = NOW()
         WHERE public.nyayaflow_leases.holder_id = EXCLUDED.holder_id
            OR public.nyayaflow_leases.expires_at < NOW()
         RETURNING holder_id`,
        [leaseKey, holderId, String(Math.max(5, Math.floor(ttlSeconds)))]
      );
      return res.rows[0]?.holder_id === holderId;
    } catch {
      return false;
    }
  }

  public async bumpPolicyConfigVersion(
    categories: CategoryMaster[],
    updatedBy = 'ADMIN'
  ): Promise<number | null> {
    if (!this.pool) return null;
    try {
      const res = await this.pool.query<{ config_version: number }>(
        `INSERT INTO public.nyayaflow_policy_meta (id, config_version, categories_json, updated_by, updated_at)
         VALUES (1, 2, $1::jsonb, $2, NOW())
         ON CONFLICT (id) DO UPDATE
           SET config_version = public.nyayaflow_policy_meta.config_version + 1,
               categories_json = EXCLUDED.categories_json,
               updated_by = EXCLUDED.updated_by,
               updated_at = NOW()
         RETURNING config_version`,
        [JSON.stringify(categories), updatedBy]
      );
      return res.rows[0]?.config_version ?? null;
    } catch {
      return null;
    }
  }

  public async fetchPolicySnapshot(): Promise<PolicySnapshotRow | null> {
    if (!this.pool) return null;
    try {
      const res = await this.pool.query<{
        config_version: number;
        categories_json: CategoryMaster[];
        updated_at: string;
      }>(
        `SELECT config_version, categories_json, updated_at::text
         FROM public.nyayaflow_policy_meta
         WHERE id = 1`
      );
      const row = res.rows[0];
      if (!row || !Array.isArray(row.categories_json) || row.categories_json.length === 0) {
        return null;
      }
      return {
        config_version: row.config_version,
        categories: row.categories_json,
        updated_at: row.updated_at,
      };
    } catch {
      return null;
    }
  }

  public async queryDistrictStats(): Promise<{
    total_grievances: number;
    pending_human_review: number;
    escalated: number;
    resolved: number;
    by_taluka: { taluka: string; count: number }[];
  } | null> {
    if (!this.pool) return null;
    try {
      const [totalsRes, talukaRes] = await Promise.all([
        this.pool.query<{
          total_grievances: string;
          pending_human_review: string;
          escalated: string;
          resolved: string;
        }>(
          `SELECT
            COUNT(*)::text AS total_grievances,
            COUNT(*) FILTER (WHERE status = 'PENDING_HUMAN_REVIEW')::text AS pending_human_review,
            COUNT(*) FILTER (WHERE status IN ('REOPENED_DISPUTE', 'ESCALATED'))::text AS escalated,
            COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'AUTO_RESOLVED', 'CLOSED'))::text AS resolved
           FROM public.nyayaflow_grievances`
        ),
        this.pool.query<{ taluka: string; count: string }>(
          `SELECT taluka_id AS taluka, COUNT(*)::text AS count
           FROM public.nyayaflow_grievances
           GROUP BY taluka_id
           ORDER BY COUNT(*) DESC
           LIMIT 20`
        ),
      ]);
      const t = totalsRes.rows[0];
      return {
        total_grievances: Number(t?.total_grievances ?? 0),
        pending_human_review: Number(t?.pending_human_review ?? 0),
        escalated: Number(t?.escalated ?? 0),
        resolved: Number(t?.resolved ?? 0),
        by_taluka: talukaRes.rows.map((r) => ({ taluka: r.taluka, count: Number(r.count) })),
      };
    } catch {
      return null;
    }
  }

  public async matchRecentTalukaGrievances(params: {
    queryEmbedding: number[];
    taluka: string;
    matchThreshold?: number;
    matchCount?: number;
  }): Promise<RecentTalukaVectorMatch[]> {
    if (!this.pool || params.queryEmbedding.length === 0) return [];
    const vecLiteral = `[${params.queryEmbedding
      .map((n) => (Number.isFinite(n) ? Number(n.toFixed(6)) : 0))
      .join(',')}]`;
    const threshold = Math.min(0.99, Math.max(0.5, params.matchThreshold ?? 0.78));
    const count = Math.min(50, Math.max(1, params.matchCount ?? 10));
    try {
      const res = await this.pool.query<RecentTalukaVectorMatch>(
        `SELECT ticket_id, taluka_id, locality, category_id, normalized_english_query, created_at::text, similarity
         FROM public.match_recent_taluka_grievances($1::vector, $2, $3, $4)`,
        [vecLiteral, params.taluka, threshold, count]
      );
      return res.rows;
    } catch {
      return [];
    }
  }

  public async fetchTicketById(ticketId: string): Promise<Grievance | null> {
    if (!this.pool || !ticketId) return null;
    try {
      const res = await this.pool.query<{ payload: Grievance }>(
        `SELECT payload
         FROM public.nyayaflow_grievances
         WHERE ticket_id = $1
         ORDER BY updated_at DESC
         LIMIT 1`,
        [ticketId]
      );
      if (res.rows[0]?.payload) return res.rows[0].payload;
      return await this.fetchRecordById<Grievance>(ticketId);
    } catch {
      return null;
    }
  }

  public async fetchTicketByTraceId(traceId: string): Promise<Grievance | null> {
    if (!this.pool || !traceId) return null;
    try {
      const res = await this.pool.query<{ payload: Grievance }>(
        `SELECT payload
         FROM public.nyayaflow_grievances
         WHERE trace_id = $1
         ORDER BY updated_at DESC
         LIMIT 1`,
        [traceId]
      );
      if (res.rows[0]?.payload) return res.rows[0].payload;
      const legacy = await this.pool.query<{ payload: Grievance }>(
        `SELECT payload
         FROM public.nyayaflow_records
         WHERE record_type = 'grievance' AND payload->>'trace_id' = $1
         LIMIT 1`,
        [traceId]
      );
      return legacy.rows[0]?.payload ?? null;
    } catch {
      return null;
    }
  }

  public async escalateBreachedSlas(nowIso = new Date().toISOString()): Promise<number> {
    if (!this.pool) return 0;
    try {
      const res = await this.pool.query<{ ticket_id: string }>(
        `UPDATE public.nyayaflow_grievances
         SET status = 'ESCALATED',
             priority_band = 'P1',
             updated_at = NOW(),
             payload = jsonb_set(
               jsonb_set(payload, '{status}', '"ESCALATED"'::jsonb, true),
               '{priority_band}',
               '"P1"'::jsonb,
               true
             )
         WHERE status IN ('OPEN', 'IN_PROGRESS', 'PENDING_HUMAN_REVIEW', 'WORK_ORDER_DISPATCHED')
           AND COALESCE(priority_band, 'P3') <> 'P1'
           AND NULLIF(payload->>'due_at', '') IS NOT NULL
           AND (payload->>'due_at')::timestamptz < $1::timestamptz
         RETURNING ticket_id`,
        [nowIso]
      );
      return res.rowCount ?? res.rows.length;
    } catch {
      return 0;
    }
  }

  public async upsertUserAccount(user: PersistedUserAccount): Promise<boolean> {
    if (!this.pool) return false;
    try {
      await this.pool.query(
        `INSERT INTO public.nyayaflow_users (
          user_id, email, full_name, role, taluka_id, auth_provider, password_hash, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)
        ON CONFLICT (email) DO NOTHING`,
        [
          user.user_id,
          user.email.trim().toLowerCase(),
          user.full_name,
          user.role,
          user.taluka_id ?? null,
          user.auth_provider,
          user.password_hash,
          user.created_at,
        ]
      );
      return true;
    } catch {
      return false;
    }
  }

  public async findUserByEmail(email: string): Promise<PersistedUserAccount | null> {
    if (!this.pool || !email) return null;
    try {
      const res = await this.pool.query<{
        user_id: string;
        email: string;
        full_name: string;
        role: PersistedUserAccount['role'];
        taluka_id: string | null;
        auth_provider: PersistedUserAccount['auth_provider'];
        password_hash: string;
        created_at: string;
      }>(
        `SELECT user_id, email, full_name, role, taluka_id, auth_provider, password_hash, created_at::text
         FROM public.nyayaflow_users
         WHERE email = $1
         LIMIT 1`,
        [email.trim().toLowerCase()]
      );
      return res.rows[0] ?? null;
    } catch {
      return null;
    }
  }

  public async listUserAccounts(): Promise<PersistedUserAccount[]> {
    if (!this.pool) return [];
    try {
      const res = await this.pool.query<{
        user_id: string;
        email: string;
        full_name: string;
        role: PersistedUserAccount['role'];
        taluka_id: string | null;
        auth_provider: PersistedUserAccount['auth_provider'];
        password_hash: string;
        created_at: string;
      }>(
        `SELECT user_id, email, full_name, role, taluka_id, auth_provider, password_hash, created_at::text
         FROM public.nyayaflow_users
         ORDER BY created_at DESC`
      );
      return res.rows;
    } catch {
      return [];
    }
  }

  public disablePool(): void {
    const pool = this.pool;
    this.pool = null;
    this.schemaReady = false;
    if (pool) {
      void pool.end().catch(() => undefined);
    }
  }

  public async close(): Promise<void> {
    const pool = this.pool;
    this.pool = null;
    if (pool) {
      await pool.end().catch(() => undefined);
    }
  }
}

export const pgRepository = new PgRepository();
