import 'dotenv/config';
import cluster from 'node:cluster';
import crypto from 'node:crypto';
import os from 'node:os';
import { resolveClusterWorkerCount, startWorkerServer } from './appServer.ts';
import { attachPrimaryIpcRelay, type ClusterSqliteTxPayload } from './cache/clusterIpc.ts';
import { persistence } from './db/persistence.ts';
import { formatDbConfigSummary, resolveProductionDbConfig } from './db/pgRepository.ts';

export { resolveClusterWorkerCount };

cluster.schedulingPolicy = cluster.SCHED_RR;

async function main() {
  const dbConfig = resolveProductionDbConfig(process.env);
  if (dbConfig.error) {
    throw new Error(`Invalid production database configuration: ${formatDbConfigSummary(dbConfig)}`);
  }
  if (process.env.NYAYAFLOW_REQUIRE_SHARED_DB === 'true' && !dbConfig.hasSharedDb) {
    throw new Error(
      'NYAYAFLOW_REQUIRE_SHARED_DB=true requires PGBOUNCER_URL, DATABASE_URL, SUPABASE_DB_URL, or SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  const requestedWorkers = resolveClusterWorkerCount();
  const hasPersistentAuthSecret = Boolean(
    process.env.SUPABASE_JWT_SECRET?.trim() || process.env.NYAYAFLOW_AUTH_SECRET?.trim()
  );
  const sqliteClusterAllowed =
    persistence.mode === 'sqlite' || process.env.NYAYAFLOW_SQLITE_PRIMARY === 'true';
  if (
    process.env.NODE_ENV === 'production' &&
    requestedWorkers > 1 &&
    ((!dbConfig.hasPgPool && !sqliteClusterAllowed) || !hasPersistentAuthSecret)
  ) {
    throw new Error(
      'Multiple production workers require PostgreSQL or SQLite persistence and a persistent signing secret'
    );
  }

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
      `[ClusterSupervisor] Spawning ${requestedWorkers} workers (SCHED_RR, mode=${modeLabel}; db: ${formatDbConfigSummary(dbConfig)}) across ${os.cpus().length} vCPUs (${Math.round(os.totalmem() / (1024 ** 3))} GB RAM)...`
    );

    let shuttingDown = false;
    let backoffMs = 100;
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

      const delay = backoffMs;
      backoffMs = Math.min(2000, backoffMs * 2);
      console.warn(
        `[ClusterSupervisor] Worker ${worker.process.pid} (slot=${slot}, primary=${wasPrimary}) exited (code=${code}, signal=${signal}); respawning in ${delay}ms (assignPrimary=${assignPrimary}).`
      );
      setTimeout(() => {
        if (shuttingDown) return;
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
      }, delay).unref();
    });

    const handleSupervisorSignal = (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[ClusterSupervisor] Received ${signal}, draining ${Object.keys(cluster.workers ?? {}).length} workers...`);
      for (const w of Object.values(cluster.workers ?? {})) {
        w?.process.kill('SIGTERM');
      }
      const finishPrimaryShutdown = () => {
        void persistence.stopBackgroundWorkers(2500).finally(() => {
          persistence.close();
          process.exit(0);
        });
      };
      const waitWorkers = setInterval(() => {
        if (Object.keys(cluster.workers ?? {}).length === 0) {
          clearInterval(waitWorkers);
          clearTimeout(forceExit);
          finishPrimaryShutdown();
        }
      }, 50);
      waitWorkers.unref();
      const forceExit = setTimeout(() => {
        clearInterval(waitWorkers);
        finishPrimaryShutdown();
      }, 26_000);
      forceExit.unref();
    };

    process.once('SIGTERM', () => handleSupervisorSignal('SIGTERM'));
    process.once('SIGINT', () => handleSupervisorSignal('SIGINT'));
    return;
  }

  const activeWorkers = Number(process.env.NYAYAFLOW_ACTIVE_WORKERS || 1);
  await startWorkerServer(activeWorkers);
  if (activeWorkers <= 1 && process.env.NYAYAFLOW_PRIMARY_WORKER !== 'false' && persistence.mode === 'sqlite') {
    persistence.startBackgroundWorkers();
  }
}

const isTestRunner =
  Boolean(process.env.NODE_TEST_CONTEXT) ||
  process.env.NODE_ENV === 'test' ||
  process.argv.some((a) => a.includes('--test'));

const entryArg = process.argv[1] || '';
const isDirectEntry =
  entryArg.endsWith('cluster.ts') ||
  entryArg.endsWith('cluster.mjs') ||
  !cluster.isPrimary;

if (!isTestRunner && isDirectEntry) {
  main().catch((err) => {
    console.error('[ClusterSupervisor] Failed to start:', err);
    process.exit(1);
  });
}
