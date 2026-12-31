import { Redis } from 'ioredis';
import type { Grievance } from '../../../Other_Files/shared/types.ts';

export const STREAM_GRIEVANCE_INGEST = 'grievance:ingest';
export const CHANNEL_CONFIG_RELOAD = 'nyayaflow:config_reload';
export const CHANNEL_STATE_MUTATED = 'nyayaflow:state_mutated';

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local max_req = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - window_ms)
local current = redis.call('ZCARD', key)
if current >= max_req then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local reset_ms = window_ms
  if oldest[2] then
    reset_ms = math.max(1000, window_ms - (now - tonumber(oldest[2])))
  end
  return {0, 0, reset_ms}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window_ms)
return {1, max_req - current - 1, window_ms}
`;

export interface SlidingRateLimitResult {
  allowed: boolean;
  remaining: number;
  resetMs: number;
}

export interface IdempotencyDecision {
  status: 'ACQUIRED' | 'DUPLICATE_PENDING' | 'DUPLICATE_COMPLETED';
  cachedResponse?: Record<string, unknown>;
}

const MAX_LOCAL_FALLBACK_ENTRIES = 10_000;

export class RedisEngine {
  private client: Redis | null = null;
  private subscriber: Redis | null = null;
  private readonly url: string | null;
  private ready = false;
  private seqCounter = 1000;

  // Bounded local fallbacks when REDIS_URL is not configured (single-node / SQLite mode)
  private readonly localIdempotency = new Map<string, { state: 'PENDING' | 'DONE'; payload?: Record<string, unknown>; expiresAt: number }>();
  private readonly localMicroCache = new Map<string, { payload: unknown; expiresAt: number }>();
  private readonly localInflightLocks = new Map<string, Promise<unknown>>();
  private readonly localPhotoHashes = new Map<string, string>();
  private readonly localTelegramUpdates = new Map<number, number>();
  private readonly localTelegramDrafts = new Map<number, { payload: string; expiresAt: number }>();
  private readonly configListeners = new Set<(version: number) => void>();
  private readonly stateListeners = new Set<(event: { kind: string; id?: string; originPid: number }) => void>();

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const raw = (env.REDIS_URL || env.REDIS_PRIVATE_URL || '').trim();
    const isTestRunner =
      Boolean(env.NODE_TEST_CONTEXT) ||
      env.NODE_ENV === 'test' ||
      process.argv.some((a) => a.includes('--test'));
    this.url = raw && !isTestRunner ? raw : null;

    if (this.url) {
      this.client = new Redis(this.url, {
        maxRetriesPerRequest: 2,
        enableReadyCheck: true,
        lazyConnect: true,
        connectTimeout: 4000,
        retryStrategy: (times) => Math.min(times * 150, 3000),
      });
      this.client.on('ready', () => {
        this.ready = true;
      });
      this.client.on('error', () => {
        this.ready = false;
      });
      this.client.on('close', () => {
        this.ready = false;
      });
    }
  }

  public get isConfigured(): boolean {
    return this.url !== null;
  }

  public get isReady(): boolean {
    return Boolean(this.client && this.ready);
  }

  public getRawClient(): Redis | null {
    return this.client;
  }

  public async connect(): Promise<boolean> {
    if (!this.client) return false;
    if (this.ready) return true;
    try {
      await this.client.connect();
      this.ready = true;
      return true;
    } catch {
      this.ready = false;
      return false;
    }
  }

  private trimBoundedMap<K, V>(map: Map<K, V>, maxSize = MAX_LOCAL_FALLBACK_ENTRIES): void {
    while (map.size >= maxSize) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  public async acquireIdempotency(key: string, ttlSec = 86400): Promise<IdempotencyDecision> {
    const cleanKey = key.trim();
    if (!cleanKey) return { status: 'ACQUIRED' };

    if (this.client && (this.ready || (await this.connect()))) {
      const redisKey = `idem:${cleanKey}`;
      try {
        const res = await this.client.set(redisKey, 'PENDING', 'EX', ttlSec, 'NX');
        if (res === 'OK') {
          return { status: 'ACQUIRED' };
        }
        const existing = await this.client.get(redisKey);
        if (!existing || existing === 'PENDING') {
          return { status: 'DUPLICATE_PENDING' };
        }
        try {
          return {
            status: 'DUPLICATE_COMPLETED',
            cachedResponse: JSON.parse(existing) as Record<string, unknown>,
          };
        } catch {
          return { status: 'DUPLICATE_PENDING' };
        }
      } catch {
        // Fall through to local bounded idempotency cache on transient Redis outage
      }
    }

    const now = Date.now();
    const existing = this.localIdempotency.get(cleanKey);
    if (existing && existing.expiresAt > now) {
      if (existing.state === 'DONE' && existing.payload) {
        return { status: 'DUPLICATE_COMPLETED', cachedResponse: existing.payload };
      }
      return { status: 'DUPLICATE_PENDING' };
    }
    this.trimBoundedMap(this.localIdempotency);
    this.localIdempotency.set(cleanKey, {
      state: 'PENDING',
      expiresAt: now + ttlSec * 1000,
    });
    return { status: 'ACQUIRED' };
  }

  public async resolveIdempotency(
    key: string,
    responsePayload: Record<string, unknown>,
    ttlSec = 86400
  ): Promise<void> {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    if (this.client && this.ready) {
      try {
        await this.client.set(`idem:${cleanKey}`, JSON.stringify(responsePayload), 'EX', ttlSec);
        return;
      } catch {
        // Fallback below
      }
    }
    this.trimBoundedMap(this.localIdempotency);
    this.localIdempotency.set(cleanKey, {
      state: 'DONE',
      payload: responsePayload,
      expiresAt: Date.now() + ttlSec * 1000,
    });
  }

  public async releaseIdempotency(key: string): Promise<void> {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    this.localIdempotency.delete(cleanKey);
    if (this.client && this.ready) {
      await this.client.del(`idem:${cleanKey}`).catch(() => undefined);
    }
  }

  public async nextTicketId(year = new Date().getUTCFullYear()): Promise<string | null> {
    if (this.client && (this.ready || (await this.connect()))) {
      try {
        const seq = await this.client.incr('nyayaflow:ticket_seq');
        const padded = String(seq + 1000).padStart(4, '0');
        return `GRV-${year}-${padded}`;
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * Commits hot grievance state, taluka active queue, trace index, and optionally
   * PostgreSQL write-behind stream event in one atomic Redis MULTI/EXEC pipeline.
   */
  public async commitGrievanceHot(
    grievance: Grievance,
    enqueueWriteBehind = true
  ): Promise<boolean> {
    if (!this.client || !(this.ready || (await this.connect()))) {
      return false;
    }
    const serialized = JSON.stringify(grievance);
    const tsScore = Date.parse(grievance.submitted_at) || Date.now();
    const talukaKey = `taluka:${grievance.taluka.toLowerCase().replace(/\s+/g, '_')}:active`;

    try {
      const pipeline = this.client.multi();
      pipeline.hset(`ticket:${grievance.id}`, {
        id: grievance.id,
        trace_id: grievance.trace_id,
        taluka: grievance.taluka,
        status: grievance.status,
        priority_band: grievance.priority_band,
        payload: serialized,
      });
      pipeline.expire(`ticket:${grievance.id}`, 172800); // 48h hot cache
      pipeline.set(`trace_ticket:${grievance.trace_id}`, grievance.id, 'EX', 172800);
      pipeline.zadd(talukaKey, tsScore, grievance.id);
      if (enqueueWriteBehind) {
        pipeline.xadd(
          STREAM_GRIEVANCE_INGEST,
          'MAXLEN',
          '~',
          '500000',
          '*',
          'ticket_id',
          grievance.id,
          'payload',
          serialized
        );
      }
      await pipeline.exec();
      return true;
    } catch {
      return false;
    }
  }

  public async getHotTicket(grievanceId: string): Promise<Grievance | null> {
    if (!this.client || !(this.ready || (await this.connect()))) {
      return null;
    }
    try {
      const raw = await this.client.hget(`ticket:${grievanceId}`, 'payload');
      if (!raw) return null;
      return JSON.parse(raw) as Grievance;
    } catch {
      return null;
    }
  }

  public async getHotTicketByTraceId(traceId: string): Promise<Grievance | null> {
    if (!this.client || !(this.ready || (await this.connect()))) {
      return null;
    }
    try {
      const ticketId = await this.client.get(`trace_ticket:${traceId}`);
      if (!ticketId) return null;
      return await this.getHotTicket(ticketId);
    } catch {
      return null;
    }
  }

  /**
   * 3-second single-flight micro-cache so concurrent dashboard refreshes trigger at most 1 loader execution.
   */
  public async getSingleFlightStats<T>(
    scope: string,
    loaderFn: () => Promise<T> | T,
    ttlSeconds = 3
  ): Promise<T> {
    const cacheKey = `stats:${scope}`;
    if (this.client && (this.ready || (await this.connect()))) {
      try {
        const cached = await this.client.get(cacheKey);
        if (cached) return JSON.parse(cached) as T;

        const lockKey = `lock:stats:${scope}`;
        const locked = await this.client.set(lockKey, '1', 'PX', 1500, 'NX');
        if (locked === 'OK') {
          try {
            const fresh = await loaderFn();
            await this.client.set(cacheKey, JSON.stringify(fresh), 'EX', ttlSeconds);
            return fresh;
          } finally {
            await this.client.del(lockKey).catch(() => undefined);
          }
        }
        // Brief jitter wait so companion worker reads newly populated micro-cache
        await new Promise((r) => setTimeout(r, 45));
        const retried = await this.client.get(cacheKey);
        if (retried) return JSON.parse(retried) as T;
      } catch {
        // Fall through to local single-flight
      }
    }

    const now = Date.now();
    const localHit = this.localMicroCache.get(cacheKey);
    if (localHit && localHit.expiresAt > now) {
      return localHit.payload as T;
    }
    const existingFlight = this.localInflightLocks.get(cacheKey);
    if (existingFlight) {
      return (await existingFlight) as T;
    }

    const work = Promise.resolve(loaderFn()).then((fresh) => {
      this.trimBoundedMap(this.localMicroCache, 500);
      this.localMicroCache.set(cacheKey, {
        payload: fresh,
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
      this.localInflightLocks.delete(cacheKey);
      return fresh;
    }).catch((err) => {
      this.localInflightLocks.delete(cacheKey);
      throw err;
    });

    this.localInflightLocks.set(cacheKey, work);
    return work;
  }

  public async evalSlidingWindowRateLimit(
    key: string,
    windowMs: number,
    max: number
  ): Promise<SlidingRateLimitResult | null> {
    if (!this.client || !this.ready) return null;
    try {
      const now = Date.now();
      const member = `${now}:${Math.random().toString(36).slice(2, 9)}`;
      const res = (await this.client.eval(
        SLIDING_WINDOW_LUA,
        1,
        `rl:${key}`,
        String(now),
        String(windowMs),
        String(max),
        member
      )) as [number, number, number];
      return {
        allowed: res[0] === 1,
        remaining: Math.max(0, Number(res[1] ?? 0)),
        resetMs: Math.max(1000, Number(res[2] ?? windowMs)),
      };
    } catch {
      return null;
    }
  }

  public async hasPhotoHash(phash: string): Promise<boolean> {
    if (!phash) return false;
    if (this.client && (this.ready || (await this.connect()))) {
      try {
        return Boolean(await this.client.exists(`phash:${phash}`));
      } catch {
        // The fingerprint is advisory. A cache outage must not prevent intake.
      }
    }
    return this.localPhotoHashes.has(phash);
  }

  public async checkAndMarkPhotoHash(
    phash: string,
    ticketId: string
  ): Promise<{ duplicateOfTicketId: string | null }> {
    const clean = phash.trim();
    if (!clean) return { duplicateOfTicketId: null };

    if (this.client && (this.ready || (await this.connect()))) {
      const key = `phash:${clean}`;
      try {
        const res = await this.client.set(key, ticketId, 'EX', 2_592_000, 'NX');
        if (res === 'OK') return { duplicateOfTicketId: null };
        const existingTicket = await this.client.get(key);
        return {
          duplicateOfTicketId: existingTicket && existingTicket !== ticketId ? existingTicket : null,
        };
      } catch {
        // Fallback below
      }
    }

    const existing = this.localPhotoHashes.get(clean);
    if (existing && existing !== ticketId) {
      return { duplicateOfTicketId: existing };
    }
    this.trimBoundedMap(this.localPhotoHashes);
    this.localPhotoHashes.set(clean, ticketId);
    return { duplicateOfTicketId: null };
  }

  public async markTelegramUpdateSeen(updateId: number): Promise<boolean> {
    if (!Number.isFinite(updateId)) return true;
    if (this.client && (this.ready || (await this.connect()))) {
      try {
        const res = await this.client.set(`tg:upd:${updateId}`, '1', 'EX', 86400, 'NX');
        return res === 'OK';
      } catch {
        // Fallback below
      }
    }
    const now = Date.now();
    const exp = this.localTelegramUpdates.get(updateId);
    if (exp && exp > now) return false;
    this.trimBoundedMap(this.localTelegramUpdates);
    this.localTelegramUpdates.set(updateId, now + 86_400_000);
    return true;
  }

  public async setTelegramDraft(
    chatId: number,
    serializedDraft: string,
    ttlSec = 1800
  ): Promise<void> {
    if (!Number.isFinite(chatId)) return;
    const ttl = Math.max(60, Math.floor(ttlSec));
    if (this.client && (this.ready || (await this.connect()))) {
      try {
        await this.client.set(`tg:draft:${chatId}`, serializedDraft, 'EX', ttl);
        return;
      } catch {
        // Fall through to bounded local draft cache
      }
    }
    this.trimBoundedMap(this.localTelegramDrafts, 2000);
    this.localTelegramDrafts.set(chatId, {
      payload: serializedDraft,
      expiresAt: Date.now() + ttl * 1000,
    });
  }

  public async getTelegramDraft(chatId: number): Promise<string | null> {
    if (!Number.isFinite(chatId)) return null;
    if (this.client && (this.ready || (await this.connect()))) {
      try {
        const raw = await this.client.get(`tg:draft:${chatId}`);
        if (raw) return raw;
      } catch {
        // Fall through to local draft cache
      }
    }
    const local = this.localTelegramDrafts.get(chatId);
    if (!local) return null;
    if (local.expiresAt <= Date.now()) {
      this.localTelegramDrafts.delete(chatId);
      return null;
    }
    return local.payload;
  }

  public async deleteTelegramDraft(chatId: number): Promise<void> {
    if (!Number.isFinite(chatId)) return;
    this.localTelegramDrafts.delete(chatId);
    if (this.client && (this.ready || (await this.connect()))) {
      await this.client.del(`tg:draft:${chatId}`).catch(() => undefined);
    }
  }

  private async ensureSubscriberConnected(): Promise<void> {
    if (!this.url || this.subscriber) return;
    try {
      this.subscriber = new Redis(this.url, {
        maxRetriesPerRequest: null,
        lazyConnect: true,
      });
      await this.subscriber.connect();
      await this.subscriber.subscribe(CHANNEL_CONFIG_RELOAD, CHANNEL_STATE_MUTATED);
      this.subscriber.on('message', (channel, message) => {
        if (channel === CHANNEL_CONFIG_RELOAD) {
          const ver = Number(message);
          if (Number.isFinite(ver)) {
            for (const fn of this.configListeners) {
              try {
                fn(ver);
              } catch {
                // Ignore subscriber callback errors
              }
            }
          }
          return;
        }
        if (channel === CHANNEL_STATE_MUTATED) {
          try {
            const parsed = JSON.parse(message) as {
              kind?: string;
              id?: string;
              originPid?: number;
            };
            if (parsed.kind) {
              for (const fn of this.stateListeners) {
                try {
                  fn({
                    kind: parsed.kind,
                    id: parsed.id,
                    originPid: Number(parsed.originPid ?? 0),
                  });
                } catch {
                  // Ignore subscriber callback errors
                }
              }
            }
          } catch {
            // Ignore malformed mutation payload
          }
        }
      });
    } catch {
      // Non-fatal in single-node deployments
    }
  }

  public async publishConfigReload(version: number): Promise<void> {
    for (const fn of this.configListeners) {
      try {
        fn(version);
      } catch {
        // Ignore subscriber error
      }
    }
    if (this.client && (this.ready || (await this.connect()))) {
      await this.client.publish(CHANNEL_CONFIG_RELOAD, String(version)).catch(() => undefined);
    }
  }

  public async subscribeConfigReload(listener: (version: number) => void): Promise<() => void> {
    this.configListeners.add(listener);
    await this.ensureSubscriberConnected();
    return () => {
      this.configListeners.delete(listener);
    };
  }

  public async publishStateMutation(kind: string, id?: string): Promise<void> {
    if (this.client && (this.ready || (await this.connect()))) {
      await this.client
        .publish(
          CHANNEL_STATE_MUTATED,
          JSON.stringify({ kind, id, originPid: process.pid })
        )
        .catch(() => undefined);
    }
  }

  public async subscribeStateMutation(
    listener: (event: { kind: string; id?: string; originPid: number }) => void
  ): Promise<() => void> {
    this.stateListeners.add(listener);
    await this.ensureSubscriberConnected();
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public async tryAcquireRedisLease(
    leaseKey: string,
    holderId: string,
    ttlSeconds = 45
  ): Promise<boolean> {
    if (!this.client || !(this.ready || (await this.connect()))) {
      return false;
    }
    const key = `lease:${leaseKey}`;
    try {
      const ttl = Math.max(5, Math.floor(ttlSeconds));
      const setOk = await this.client.set(key, holderId, 'EX', ttl, 'NX');
      if (setOk === 'OK') return true;
      const current = await this.client.get(key);
      if (current === holderId) {
        await this.client.expire(key, ttl);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  public async cacheEmbedding(cacheKey: string, vector: number[], ttlSec = 600): Promise<void> {
    if (!this.client || !this.ready || vector.length === 0) return;
    await this.client
      .set(`embed:${cacheKey}`, JSON.stringify(vector), 'EX', ttlSec)
      .catch(() => undefined);
  }

  public async getCachedEmbedding(cacheKey: string): Promise<number[] | null> {
    if (!this.client || !this.ready) return null;
    try {
      const raw = await this.client.get(`embed:${cacheKey}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) && parsed.length > 0 ? (parsed as number[]) : null;
    } catch {
      return null;
    }
  }

  public async close(): Promise<void> {
    this.ready = false;
    await Promise.allSettled([
      this.subscriber?.quit() ?? Promise.resolve(),
      this.client?.quit() ?? Promise.resolve(),
    ]);
  }
}

export const redisEngine = new RedisEngine();
