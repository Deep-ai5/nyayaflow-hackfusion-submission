import 'dotenv/config';
import cluster from 'node:cluster';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { resolveClusterWorkerCount, startWorkerServer } from './src/appServer.ts';
import { attachPrimaryIpcRelay, type ClusterSqliteTxPayload } from './src/cache/clusterIpc.ts';
import { persistence } from './src/db/persistence.ts';
import {
  formatDbConfigSummary,
  resolveProductionDbConfig,
} from './src/db/pgRepository.ts';

function appendStartupLog(line: string) {
  try {
    fs.appendFileSync('/tmp/nyayaflow-dev-startup.log', `[${new Date().toISOString()}] pid=${process.pid} ${line}\n`);
  } catch {
    // Ignore non-fatal log write failure
  }
}

process.on('uncaughtException', (err) => {
  appendStartupLog(`uncaughtException: ${err?.stack || err?.message || String(err)}`);
  console.error('Uncaught exception in NyayaFlow server:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
  appendStartupLog(`unhandledRejection: ${msg}`);
  console.error('Unhandled rejection in NyayaFlow server:', reason);
});

async function main() {
  const isDevPreview =
    process.env.npm_lifecycle_event === 'dev' ||
    Boolean(process.env.K_SERVICE?.startsWith('ais-dev-'));
  appendStartupLog(
    `boot lifecycle=${process.env.npm_lifecycle_event ?? 'none'} nodeEnv=${process.env.NODE_ENV ?? 'unset'} kService=${process.env.K_SERVICE ?? 'none'} persistence=${persistence.mode}`
  );

  const dbConfig = resolveProductionDbConfig(process.env);
  if (dbConfig.error) {
    if (!isDevPreview && (process.env.NODE_ENV === 'production' || process.env.NYAYAFLOW_REQUIRE_SHARED_DB === 'true')) {
      throw new Error(`Invalid production database configuration: ${formatDbConfigSummary(dbConfig)}`);
    }
    console.warn(`[Server] Ignoring invalid dev database configuration (${formatDbConfigSummary(dbConfig)}); using local SQLite.`);
  }
  if (!isDevPreview && process.env.NYAYAFLOW_REQUIRE_SHARED_DB === 'true' && !dbConfig.hasSharedDb) {
    throw new Error(
      'NYAYAFLOW_REQUIRE_SHARED_DB=true requires PGBOUNCER_URL, DATABASE_URL, SUPABASE_DB_URL, or SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  const isDevSingleWorker =
    (process.env.NODE_ENV === 'development' || isDevPreview) &&
    process.env.NYAYAFLOW_DEV_CLUSTER !== 'true';
  const requestedWorkers = isDevSingleWorker
    ? 1
    : resolveClusterWorkerCount({
        ...process.env,
        NYAYAFLOW_WORKERS: process.env.NYAYAFLOW_WORKERS || '1',
        WEB_CONCURRENCY: process.env.WEB_CONCURRENCY || '',
      });
  const usesSharedDb = persistence.isSharedDbEnabled;
  const usesRedis = Boolean(process.env.REDIS_URL?.trim());
  const modeLabel = usesSharedDb
    ? usesRedis
      ? `redis+${dbConfig.provider}`
      : dbConfig.provider
    : persistence.isBackgroundSyncEnabled
    ? 'ipc+sqlite+sync'
    : `ipc+${persistence.mode}`;

  if (cluster.isPrimary && requestedWorkers > 1) {
    const serviceShard = process.env.NYAYAFLOW_SERVICE_SHARD || String(10 + (process.pid % 89));
    const sharedAuthSecret =
      process.env.SUPABASE_JWT_SECRET?.trim() ||
      process.env.NYAYAFLOW_AUTH_SECRET?.trim() ||
      crypto.randomBytes(32).toString('hex');

    const handlePrimarySqliteTx = (tx: ClusterSqliteTxPayload) => {
      try {
        const txCount = persistence.commitSqliteTx(tx);
        return { ok: true, txCount };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    };

    attachPrimaryIpcRelay(cluster, {
      onSqliteTx: usesSharedDb ? undefined : handlePrimarySqliteTx,
      onPersistenceBatch: usesSharedDb
        ? undefined
        : (rows) => {
            persistence.writeSqliteBatch(
              rows as Parameters<typeof persistence.writeSqliteBatch>[0]
            );
          },
    });

    if (!usesSharedDb && persistence.mode === 'sqlite') {
      persistence.startBackgroundWorkers(undefined, { runSync: true, runJobs: false });
    }

    console.log(
      `[Cluster] Spawning ${requestedWorkers} NyayaFlow worker processes (${modeLabel}; db: ${formatDbConfigSummary(dbConfig)}) across ${os.cpus().length} vCPUs (${Math.round(os.totalmem() / (1024 ** 3))} GB RAM)...`
    );

    let shuttingDown = false;
    let primaryWorkerId: number | null = null;
    let pendingPrimaryRespawn = false;
    const workerSlots = new Map<number, number>();

    for (let i = 0; i < requestedWorkers; i += 1) {
      const slot = i + 1;
      const isPrimaryRole = i === 0;
      const spawned = cluster.fork({
        NYAYAFLOW_ACTIVE_WORKERS: String(requestedWorkers),
        NYAYAFLOW_WORKER_ID: String(slot),
        NYAYAFLOW_SERVICE_SHARD: serviceShard,
        NYAYAFLOW_PRIMARY_WORKER: isPrimaryRole ? 'true' : 'false',
        ...(process.env.SUPABASE_JWT_SECRET?.trim()
          ? {}
          : { NYAYAFLOW_AUTH_SECRET: sharedAuthSecret }),
      });
      workerSlots.set(spawned.id, slot);
      if (isPrimaryRole) {
        primaryWorkerId = spawned.id;
      }
    }

    cluster.on('exit', (worker, code, signal) => {
      if (shuttingDown) return;
      const wasPrimary = worker.id === primaryWorkerId;
      if (wasPrimary) {
        primaryWorkerId = null;
      }
      const assignPrimary = wasPrimary || (primaryWorkerId === null && !pendingPrimaryRespawn);
      if (assignPrimary) {
        pendingPrimaryRespawn = true;
      }
      const slot = workerSlots.get(worker.id) ?? ((worker.id % requestedWorkers) + 1);
      workerSlots.delete(worker.id);
      console.warn(
        `[Cluster] Worker ${worker.process.pid} (slot=${slot}, primary=${wasPrimary}) exited (code=${code}, signal=${signal}); spawning replacement (assignPrimary=${assignPrimary}).`
      );
      const replacement = cluster.fork({
        NYAYAFLOW_ACTIVE_WORKERS: String(requestedWorkers),
        NYAYAFLOW_WORKER_ID: String(slot),
        NYAYAFLOW_SERVICE_SHARD: serviceShard,
        NYAYAFLOW_PRIMARY_WORKER: assignPrimary ? 'true' : 'false',
        ...(process.env.SUPABASE_JWT_SECRET?.trim()
          ? {}
          : { NYAYAFLOW_AUTH_SECRET: sharedAuthSecret }),
      });
      workerSlots.set(replacement.id, slot);
      if (assignPrimary) {
        primaryWorkerId = replacement.id;
        pendingPrimaryRespawn = false;
      }
    });

    const handleSignal = (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[Cluster] Received ${signal}, draining ${Object.keys(cluster.workers ?? {}).length} workers...`);
      for (const w of Object.values(cluster.workers ?? {})) {
        w?.process.kill('SIGTERM');
      }
      const finishPrimaryShutdown = () => {
        void persistence.stopBackgroundWorkers(2500).finally(() => {
          persistence.close();
          process.exit(0);
        });
      };
      const waitTimer = setInterval(() => {
        if (Object.keys(cluster.workers ?? {}).length === 0) {
          clearInterval(waitTimer);
          clearTimeout(forceTimer);
          finishPrimaryShutdown();
        }
      }, 50);
      waitTimer.unref();
      const forceTimer = setTimeout(() => {
        clearInterval(waitTimer);
        finishPrimaryShutdown();
      }, 26_000);
      forceTimer.unref();
    };
    process.once('SIGTERM', () => handleSignal('SIGTERM'));
    process.once('SIGINT', () => handleSignal('SIGINT'));
    return;
  }

  console.log(`[Server] Starting NyayaFlow (mode=${modeLabel}; db: ${formatDbConfigSummary(dbConfig)})`);
  const activeWorkers = Number(process.env.NYAYAFLOW_ACTIVE_WORKERS || 1);
  await startWorkerServer(activeWorkers);
  if (activeWorkers <= 1 && process.env.NYAYAFLOW_PRIMARY_WORKER !== 'false' && persistence.mode === 'sqlite') {
    persistence.startBackgroundWorkers();
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  appendStartupLog(`main_error: ${msg}`);
  console.error('Failed to start NyayaFlow server:', err);
  process.exit(1);
});
