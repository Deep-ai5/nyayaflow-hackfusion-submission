import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import os from 'node:os';
import type { NextFunction, Request, Response } from 'express';
import type { RuntimeMetricsSnapshot } from '../../../Other_Files/shared/types.ts';

const LATENCY_RING_SIZE = 2048;

export class RuntimeMetricsCollector {
  private readonly startedAt = Date.now();
  private readonly loopDelay: IntervalHistogram;
  private readonly latencyRing = new Float64Array(LATENCY_RING_SIZE);
  private latencyCount = 0;
  private latencyIdx = 0;

  // 10-second sliding window request buckets
  private readonly rpsBuckets = new Int32Array(10);
  private lastBucketSec = Math.floor(Date.now() / 1000);

  public totalRequests = 0;
  public inFlight = 0;
  public peakInFlight = 0;
  public status2xx = 0;
  public status4xx = 0;
  public status429 = 0;
  public status503 = 0;
  public status5xx = 0;
  public shedTotal = 0;
  public lastShedReason: string | null = null;
  public workerCount = 1;

  private rollingLagP95Ms = 0;
  private rollingLagP99Ms = 0;
  private rollingLagMeanMs = 0;
  private rollingLagMinMs = 0;
  private rollingLagMaxMs = 0;
  private lifetimeMaxLagMs = 0;
  private liveCachedLagP99Ms = 0;
  private readonly lagSampleTimer: NodeJS.Timeout;
  private readonly lagResetTimer: NodeJS.Timeout;

  private aiTotalCalls = 0;
  private aiTier0BypassedCalls = 0;
  private aiLiveLlmCalls = 0;
  private aiFallbackCalls = 0;
  private aiPromptTokens = 0;
  private aiCompletionTokens = 0;
  private aiCachedTokens = 0;
  private aiTotalTokens = 0;
  private aiByModel = new Map<
    string,
    {
      calls: number;
      prompt_tokens: number;
      completion_tokens: number;
      cached_tokens: number;
      total_tokens: number;
    }
  >();

  constructor() {
    this.loopDelay = monitorEventLoopDelay({ resolution: 10 });
    this.loopDelay.enable();
    // Sample P99 every 100ms so load-shedding middleware reads an O(1) scalar instead of querying HDR histogram per request
    this.lagSampleTimer = setInterval(() => {
      const p99 = this.loopDelay.percentile(99);
      this.liveCachedLagP99Ms =
        Number.isFinite(p99) && p99 > 0 && p99 < 9e18 ? Number((p99 / 1e6).toFixed(2)) : 0;
    }, 100);
    this.lagSampleTimer.unref();
    // Sample & reset every 4s so historical spikes do not permanently lock adaptive load shedding
    this.lagResetTimer = setInterval(() => {
      this.sampleAndResetLoopDelay();
    }, 4000);
    this.lagResetTimer.unref();
  }

  public recordAiUsage(params: {
    model: string;
    kind: 'tier0' | 'live_llm' | 'fallback';
    promptTokens?: number;
    completionTokens?: number;
    cachedTokens?: number;
    totalTokens?: number;
  }): void {
    const promptTokens = Math.max(0, Math.round(params.promptTokens ?? 0));
    const completionTokens = Math.max(0, Math.round(params.completionTokens ?? 0));
    const cachedTokens = Math.max(0, Math.round(params.cachedTokens ?? 0));
    const totalTokens = Math.max(
      promptTokens + completionTokens,
      Math.round(params.totalTokens ?? promptTokens + completionTokens)
    );

    this.aiTotalCalls += 1;
    if (params.kind === 'tier0') this.aiTier0BypassedCalls += 1;
    else if (params.kind === 'fallback') this.aiFallbackCalls += 1;
    else this.aiLiveLlmCalls += 1;

    this.aiPromptTokens += promptTokens;
    this.aiCompletionTokens += completionTokens;
    this.aiCachedTokens += cachedTokens;
    this.aiTotalTokens += totalTokens;

    const existing = this.aiByModel.get(params.model) ?? {
      calls: 0,
      prompt_tokens: 0,
      completion_tokens: 0,
      cached_tokens: 0,
      total_tokens: 0,
    };
    existing.calls += 1;
    existing.prompt_tokens += promptTokens;
    existing.completion_tokens += completionTokens;
    existing.cached_tokens += cachedTokens;
    existing.total_tokens += totalTokens;
    this.aiByModel.set(params.model, existing);
  }

  private sampleAndResetLoopDelay(): void {
    const toMs = (ns: number) =>
      Number.isFinite(ns) && ns > 0 && ns < 9e18 ? Number((ns / 1e6).toFixed(2)) : 0;
    this.rollingLagMinMs = toMs(this.loopDelay.min);
    this.rollingLagMeanMs = toMs(this.loopDelay.mean);
    this.rollingLagP95Ms = toMs(this.loopDelay.percentile(95));
    this.rollingLagP99Ms = toMs(this.loopDelay.percentile(99));
    this.rollingLagMaxMs = toMs(this.loopDelay.max);
    this.liveCachedLagP99Ms = this.rollingLagP99Ms;
    if (this.rollingLagMaxMs > this.lifetimeMaxLagMs) {
      this.lifetimeMaxLagMs = this.rollingLagMaxMs;
    }
    this.loopDelay.reset();
  }

  private advanceBucket(nowSec: number): void {
    const diff = nowSec - this.lastBucketSec;
    if (diff <= 0) return;
    if (diff >= 10) {
      this.rpsBuckets.fill(0);
    } else {
      for (let i = 1; i <= diff; i += 1) {
        this.rpsBuckets[(this.lastBucketSec + i) % 10] = 0;
      }
    }
    this.lastBucketSec = nowSec;
  }

  public recordRequestStart(): void {
    const nowSec = Math.floor(Date.now() / 1000);
    this.advanceBucket(nowSec);
    this.rpsBuckets[nowSec % 10] += 1;
    this.totalRequests += 1;
    this.inFlight += 1;
    if (this.inFlight > this.peakInFlight) {
      this.peakInFlight = this.inFlight;
    }
  }

  public recordRequestEnd(statusCode: number, durationMs: number, isSse = false): void {
    if (this.inFlight > 0) this.inFlight -= 1;

    if (statusCode === 429) {
      this.status429 += 1;
      this.status4xx += 1;
    } else if (statusCode === 503) {
      this.status503 += 1;
      this.status5xx += 1;
    } else if (statusCode >= 500) {
      this.status5xx += 1;
    } else if (statusCode >= 400) {
      this.status4xx += 1;
    } else {
      this.status2xx += 1;
    }

    if (!isSse) {
      this.latencyRing[this.latencyIdx] = durationMs;
      this.latencyIdx = (this.latencyIdx + 1) % LATENCY_RING_SIZE;
      if (this.latencyCount < LATENCY_RING_SIZE) {
        this.latencyCount += 1;
      }
    }
  }

  public recordShed(reason: string): void {
    this.shedTotal += 1;
    this.lastShedReason = reason;
  }

  public getCurrentEventLoopLagMs(): number {
    return this.liveCachedLagP99Ms > 0 ? this.liveCachedLagP99Ms : this.rollingLagP99Ms;
  }

  public getRecentRps(): number {
    const nowSec = Math.floor(Date.now() / 1000);
    this.advanceBucket(nowSec);
    let sum = 0;
    for (let i = 0; i < 10; i += 1) {
      sum += this.rpsBuckets[i];
    }
    return Number((sum / 10).toFixed(1));
  }

  private computeLatencyPercentiles() {
    if (this.latencyCount === 0) {
      return { sample_count: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
    }
    const sorted = Array.from(this.latencyRing.subarray(0, this.latencyCount)).sort((a, b) => a - b);
    let sum = 0;
    for (let i = 0; i < sorted.length; i += 1) sum += sorted[i];
    const pick = (pct: number) =>
      Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * pct))].toFixed(2));
    return {
      sample_count: sorted.length,
      mean: Number((sum / sorted.length).toFixed(2)),
      p50: pick(0.5),
      p95: pick(0.95),
      p99: pick(0.99),
      max: Number(sorted[sorted.length - 1].toFixed(2)),
    };
  }

  public getSnapshot(params: {
    loadSheddingEnabled: boolean;
    maxInFlight: number;
    maxEventLoopLagMs: number;
    persistenceStats: {
      mode: 'supabase' | 'sqlite' | 'memory';
      sqlite_writes: number;
      sqlite_transactions: number;
      avg_write_ms: number;
    };
  }): RuntimeMetricsSnapshot & {
    worker_id: string;
    pid: number;
    process: RuntimeMetricsSnapshot['process'] & { worker_id: string };
  } {
    const mem = process.memoryUsage();
    const toMb = (bytes: number) => Number((bytes / (1024 * 1024)).toFixed(1));
    const toMs = (ns: number) =>
      Number.isFinite(ns) && ns > 0 && ns < 9e18 ? Number((ns / 1e6).toFixed(2)) : 0;
    const liveP99 = toMs(this.loopDelay.percentile(99));
    const liveMax = toMs(this.loopDelay.max);
    const loopLagP99 = liveP99 > 0 ? liveP99 : this.rollingLagP99Ms;
    const peakLagMax = Math.max(this.lifetimeMaxLagMs, liveMax, this.rollingLagMaxMs);

    const byModel: NonNullable<RuntimeMetricsSnapshot['ai_usage']>['by_model'] = {};
    for (const [model, stats] of this.aiByModel.entries()) {
      byModel[model] = { ...stats };
    }

    const workerId = process.env.NYAYAFLOW_WORKER_ID?.trim() || '1';

    return {
      worker_id: workerId,
      pid: process.pid,
      collected_at: new Date().toISOString(),
      uptime_sec: Math.round((Date.now() - this.startedAt) / 1000),
      process: {
        pid: process.pid,
        worker_id: workerId,
        node_version: process.version,
        workers: this.workerCount,
        rss_mb: toMb(mem.rss),
        heap_used_mb: toMb(mem.heapUsed),
        heap_total_mb: toMb(mem.heapTotal),
        external_mb: toMb(mem.external),
      },
      event_loop_delay_ms: {
        min: toMs(this.loopDelay.min) || this.rollingLagMinMs,
        mean: toMs(this.loopDelay.mean) || this.rollingLagMeanMs,
        p50: toMs(this.loopDelay.percentile(50)),
        p95: toMs(this.loopDelay.percentile(95)) || this.rollingLagP95Ms,
        p99: loopLagP99,
        max: peakLagMax,
      },
      http: {
        total_requests: this.totalRequests,
        in_flight: this.inFlight,
        peak_in_flight: this.peakInFlight,
        rps_recent_10s: this.getRecentRps(),
        status_2xx: this.status2xx,
        status_4xx: this.status4xx,
        status_429: this.status429,
        status_503: this.status503,
        status_5xx: this.status5xx,
        latency_ms: this.computeLatencyPercentiles(),
      },
      load_shedding: {
        enabled: params.loadSheddingEnabled,
        active:
          params.loadSheddingEnabled &&
          (this.inFlight >= params.maxInFlight || loopLagP99 >= params.maxEventLoopLagMs),
        max_in_flight: params.maxInFlight,
        max_event_loop_lag_ms: params.maxEventLoopLagMs,
        shed_total: this.shedTotal,
        last_shed_reason: this.lastShedReason,
      },
      persistence: params.persistenceStats,
      ai_usage: {
        total_calls: this.aiTotalCalls,
        tier0_bypassed_calls: this.aiTier0BypassedCalls,
        live_llm_calls: this.aiLiveLlmCalls,
        fallback_calls: this.aiFallbackCalls,
        prompt_tokens: this.aiPromptTokens,
        completion_tokens: this.aiCompletionTokens,
        cached_tokens: this.aiCachedTokens,
        total_tokens: this.aiTotalTokens,
        by_model: byModel,
      },
    };
  }

  public getMetricsSnapshot(params: {
    loadSheddingEnabled: boolean;
    maxInFlight: number;
    maxEventLoopLagMs: number;
    persistenceStats: {
      mode: 'supabase' | 'sqlite' | 'memory';
      sqlite_writes: number;
      sqlite_transactions: number;
      avg_write_ms: number;
    };
  }) {
    return this.getSnapshot(params);
  }

  public getHostCpuCount(): number {
    return os.cpus().length || 1;
  }
}

export const runtimeMetrics = new RuntimeMetricsCollector();

export function createMetricsMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const start = performance.now();
    let finalized = false;
    runtimeMetrics.recordRequestStart();

    const finalize = () => {
      if (finalized) return;
      finalized = true;
      const isSse = req.path.endsWith('/events');
      runtimeMetrics.recordRequestEnd(res.statusCode, performance.now() - start, isSse);
    };

    res.on('finish', finalize);
    res.on('close', finalize);
    next();
  };
}
