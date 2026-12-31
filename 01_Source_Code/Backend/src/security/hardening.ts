import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { redisEngine } from '../cache/redisEngine.ts';
import { runtimeMetrics } from '../observability/runtimeMetrics.ts';

/**
 * Baseline HTTP security headers compatible with embedded preview iframes
 * and browser microphone/OAuth-popup flows.
 * Intentionally omits X-Frame-Options so iframe hosts continue to render.
 */
export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=(), microphone=(self)');
  next();
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  maxEntries?: number;
  skip?: (req: Request) => boolean;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const { windowMs, max, keyPrefix, maxEntries = 10_000, skip } = options;
  const buckets = new Map<string, Bucket>();

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, Math.max(windowMs, 30_000));
  sweepTimer.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (skip?.(req)) {
      next();
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${clientIp}`;

    // Atomic distributed Redis Lua sliding window across all cluster workers when REDIS_URL is configured
    if (redisEngine.isReady) {
      void redisEngine
        .evalSlidingWindowRateLimit(key, windowMs, max)
        .then((result) => {
          if (!result) {
            applyLocalRateLimit();
            return;
          }
          const resetSeconds = Math.max(1, Math.ceil(result.resetMs / 1000));
          res.setHeader('RateLimit-Limit', String(max));
          res.setHeader('RateLimit-Remaining', String(result.remaining));
          res.setHeader('RateLimit-Reset', String(resetSeconds));
          if (!result.allowed) {
            res.setHeader('Retry-After', String(resetSeconds));
            res.status(429).json({
              ok: false,
              error: 'Too many requests. Please wait a moment and retry.',
              rule_id: 'RULE_RATE_LIMIT',
              retry_after_seconds: resetSeconds,
            });
            return;
          }
          next();
        })
        .catch(() => applyLocalRateLimit());
      return;
    }

    applyLocalRateLimit();

    function applyLocalRateLimit(): void {
      const now = Date.now();
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        if (buckets.size >= maxEntries) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey !== undefined) {
            buckets.delete(oldestKey);
          }
        }
        bucket = { count: 0, resetAt: now + windowMs };
        buckets.set(key, bucket);
      }

      bucket.count += 1;
      const remaining = Math.max(0, max - bucket.count);
      const resetSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

      res.setHeader('RateLimit-Limit', String(max));
      res.setHeader('RateLimit-Remaining', String(remaining));
      res.setHeader('RateLimit-Reset', String(resetSeconds));

      if (bucket.count > max) {
        res.setHeader('Retry-After', String(resetSeconds));
        res.status(429).json({
          ok: false,
          error: 'Too many requests. Please wait a moment and retry.',
          rule_id: 'RULE_RATE_LIMIT',
          retry_after_seconds: resetSeconds,
        });
        return;
      }

      next();
    }
  };
}

export interface LoadShedderOptions {
  enabled?: boolean;
  maxInFlight?: number;
  maxEventLoopLagMs?: number;
  skip?: (req: Request) => boolean;
}

/**
 * Adaptive Load-Shedding Middleware:
 * Protects Node.js event loop and V8 heap from cascading queue-timeout collapse
 * during district-wide bursts ("all Nanded at once"). Sheds excess load early with
 * HTTP 503 + Retry-After so healthy in-flight requests finish fast with 0% 500s.
 */
export function createLoadShedder(options: LoadShedderOptions = {}): RequestHandler {
  const enabled = options.enabled ?? process.env.NYAYAFLOW_LOAD_SHEDDING !== 'false';
  const maxInFlight = Math.max(10, options.maxInFlight ?? 110);
  const maxLagMs = Math.max(25, options.maxEventLoopLagMs ?? 140);

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!enabled || options.skip?.(req)) {
      next();
      return;
    }

    const inFlight = runtimeMetrics.inFlight;
    const lagMs = runtimeMetrics.getCurrentEventLoopLagMs();

    let reason: string | null = null;
    if (inFlight > maxInFlight) {
      reason = `in_flight(${inFlight}) > max(${maxInFlight})`;
    } else if (lagMs > maxLagMs) {
      reason = `event_loop_lag_p99(${lagMs}ms) > max(${maxLagMs}ms)`;
    }

    if (reason) {
      runtimeMetrics.recordShed(reason);
      res.setHeader('Retry-After', '2');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Connection', 'close');
      }
      res.status(503).json({
        ok: false,
        error: 'System experiencing district surge; request shed gracefully. Please retry shortly.',
        rule_id: 'RULE_ADAPTIVE_LOAD_SHEDDING',
        retry_after_seconds: 2,
        reason,
      });
      return;
    }

    next();
  };
}
