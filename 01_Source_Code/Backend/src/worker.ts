import 'dotenv/config';
import type { Grievance } from '../../Other_Files/shared/types.ts';
import { redisEngine, STREAM_GRIEVANCE_INGEST } from './cache/redisEngine.ts';
import { pgRepository } from './db/pgRepository.ts';

const CONSUMER_GROUP = 'pg_flusher';
const CONSUMER_NAME = `batch_worker_${process.pid}`;
const BATCH_SIZE = Math.max(50, Math.min(1000, Number(process.env.NYAYAFLOW_FLUSH_BATCH_SIZE) || 500));
const BLOCK_MS = Math.max(50, Math.min(2000, Number(process.env.NYAYAFLOW_FLUSH_BLOCK_MS) || 200));

let stopping = false;
let totalFlushed = 0;

async function ensureConsumerGroup(): Promise<boolean> {
  const client = redisEngine.getRawClient();
  if (!client || !(await redisEngine.connect())) return false;
  try {
    await client.xgroup('CREATE', STREAM_GRIEVANCE_INGEST, CONSUMER_GROUP, '0', 'MKSTREAM');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('BUSYGROUP')) {
      console.warn(`[BatchWorker] XGROUP CREATE notice: ${msg}`);
    }
  }
  return true;
}

let lastRecoveryAt = 0;

async function persistParsedStreamEntries(entries: [string, string[]][]): Promise<number> {
  const client = redisEngine.getRawClient();
  if (!client || entries.length === 0) return 0;

  const entryIds: string[] = [];
  const grievances: Grievance[] = [];

  for (const [id, fields] of entries) {
    entryIds.push(id);
    for (let i = 0; i < fields.length; i += 2) {
      if (fields[i] === 'payload' && fields[i + 1]) {
        try {
          grievances.push(JSON.parse(fields[i + 1]) as Grievance);
        } catch {
          // Skip malformed entry while still ACKing so stream doesn't wedge
        }
        break;
      }
    }
  }

  if (grievances.length > 0 && pgRepository.isEnabled) {
    await pgRepository.bulkInsertGrievances(grievances);
  }

  if (entryIds.length > 0) {
    await client.xack(STREAM_GRIEVANCE_INGEST, CONSUMER_GROUP, ...entryIds);
  }
  totalFlushed += grievances.length;
  return grievances.length;
}

export async function recoverStalePendingEntries(minIdleMs = 30_000): Promise<number> {
  const client = redisEngine.getRawClient();
  if (!client || !redisEngine.isReady) return 0;

  let recoveredTotal = 0;
  let cursor = '0-0';

  try {
    for (let round = 0; round < 5; round += 1) {
      const res = (await client.xautoclaim(
        STREAM_GRIEVANCE_INGEST,
        CONSUMER_GROUP,
        CONSUMER_NAME,
        minIdleMs,
        cursor,
        'COUNT',
        BATCH_SIZE
      )) as [string, [string, string[]][], ...unknown[]] | null;

      if (!res || !Array.isArray(res) || !Array.isArray(res[1]) || res[1].length === 0) {
        break;
      }

      recoveredTotal += await persistParsedStreamEntries(res[1]);
      cursor = String(res[0] || '0-0');
      if (cursor === '0-0') break;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('NOGROUP')) {
      console.warn(`[BatchWorker] XAUTOCLAIM recovery notice: ${msg}`);
    }
  }

  if (recoveredTotal > 0) {
    console.log(`[BatchWorker] Reclaimed & persisted ${recoveredTotal} stale pending grievance(s).`);
  }
  return recoveredTotal;
}

export async function flushStreamBatchOnce(): Promise<number> {
  const client = redisEngine.getRawClient();
  if (!client || !redisEngine.isReady) return 0;

  const now = Date.now();
  if (now - lastRecoveryAt >= 30_000) {
    lastRecoveryAt = now;
    await recoverStalePendingEntries(30_000);
  }

  // Read up to BATCH_SIZE pending entries waiting <= BLOCK_MS
  const raw = (await client.xreadgroup(
    'GROUP',
    CONSUMER_GROUP,
    CONSUMER_NAME,
    'COUNT',
    BATCH_SIZE,
    'BLOCK',
    BLOCK_MS,
    'STREAMS',
    STREAM_GRIEVANCE_INGEST,
    '>'
  )) as [string, [string, string[]][]][] | null;

  if (!raw || raw.length === 0) return 0;

  let flushed = 0;
  for (const [, entries] of raw) {
    flushed += await persistParsedStreamEntries(entries);
  }
  return flushed;
}

export async function runMaintenanceSweep(): Promise<{
  escalated: number;
  statsRefreshed: boolean;
}> {
  if (!pgRepository.isEnabled) {
    return { escalated: 0, statsRefreshed: false };
  }
  let escalated = 0;
  let statsRefreshed = false;
  try {
    // The leased application scheduler owns transitions for both SQLite and PostgreSQL.
    const stats = await pgRepository.queryDistrictStats();
    if (stats) {
      await redisEngine.getSingleFlightStats('district', async () => stats, 5);
      statsRefreshed = true;
    }
  } catch (err) {
    console.warn('[BatchWorker] Maintenance sweep warning:', err instanceof Error ? err.message : err);
  }
  return { escalated, statsRefreshed };
}

async function startSingletonWorker(): Promise<void> {
  const hasRedis = await ensureConsumerGroup();
  const hasPg = await pgRepository.ensureReady();

  if (!hasRedis || !hasPg) {
    console.warn(
      `[BatchWorker] Waiting/idling (redisReady=${hasRedis}, pgReady=${hasPg}). Set REDIS_URL and DATABASE_URL/PGBOUNCER_URL to run Redis->Postgres stream flushing.`
    );
  } else {
    console.log(
      `[BatchWorker] Active on stream "${STREAM_GRIEVANCE_INGEST}" (group=${CONSUMER_GROUP}, batch=${BATCH_SIZE}, block=${BLOCK_MS}ms).`
    );
    await recoverStalePendingEntries(10_000);
  }

  const sweepTimer = setInterval(() => {
    void runMaintenanceSweep();
  }, 60_000);
  sweepTimer.unref();

  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[BatchWorker] Draining and shutting down (${signal}, totalFlushed=${totalFlushed})...`);
    clearInterval(sweepTimer);
    if (redisEngine.isReady && pgRepository.isEnabled) {
      await flushStreamBatchOnce().catch(() => undefined);
    }
    await Promise.allSettled([redisEngine.close(), pgRepository.close()]);
    process.exit(0);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  while (!stopping) {
    try {
      if (redisEngine.isReady) {
        await flushStreamBatchOnce();
      } else {
        await new Promise((r) => setTimeout(r, 2000));
        await ensureConsumerGroup();
      }
    } catch (err) {
      console.error('[BatchWorker] Loop error:', err instanceof Error ? err.message : err);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

const isTestRunner =
  Boolean(process.env.NODE_TEST_CONTEXT) ||
  process.env.NODE_ENV === 'test' ||
  process.argv.some((a) => a.includes('--test'));

if (!isTestRunner) {
  startSingletonWorker().catch((err) => {
    console.error('[BatchWorker] Fatal startup error:', err);
    process.exit(1);
  });
}
