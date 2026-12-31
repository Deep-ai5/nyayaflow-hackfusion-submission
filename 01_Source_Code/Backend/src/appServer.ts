import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedGrievancesFromDataset } from './db/datasetSeeder.ts';
import { redisEngine } from './cache/redisEngine.ts';
import { persistence } from './db/persistence.ts';
import { pgRepository } from './db/pgRepository.ts';
import { globalStore } from './db/store.ts';
import {writingCases} from './workflow/writes.ts';
import {tick,refreshRisk} from './workflow/cases.ts';
import { attachLiveVoiceWebSocket } from './live/liveVoiceBridge.ts';
import { createMetricsMiddleware, runtimeMetrics } from './observability/runtimeMetrics.ts';
import { drainSharedOutbox, outboxJob } from './controlPlane/outboxDelivery.ts';
import { createApiRouter } from './routes.ts';
import { startTelegramBot } from './integrations/telegramBot.ts';
import { createLoadShedder, createRateLimiter, securityHeaders } from './security/hardening.ts';
import { userService } from './security/userService.ts';

function getContainerMemoryBytes(): number {
  const hostMem = os.totalmem();
  try {
    if (fs.existsSync('/sys/fs/cgroup/memory.max')) {
      const raw = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
      const parsed = Number(raw);
      if (raw !== 'max' && Number.isFinite(parsed) && parsed > 0) {
        return Math.min(hostMem, parsed);
      }
    }
    if (fs.existsSync('/sys/fs/cgroup/memory/memory.limit_in_bytes')) {
      const parsed = Number(fs.readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8').trim());
      if (Number.isFinite(parsed) && parsed > 0 && parsed < hostMem) {
        return parsed;
      }
    }
  } catch {
    // Ignore cgroup read errors on non-Linux hosts
  }
  return hostMem;
}

export function resolveClusterWorkerCount(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.WEB_CONCURRENCY || env.NYAYAFLOW_WORKERS || '1').trim().toLowerCase();
  const cpuCount = os.cpus().length || 1;
  const maxByRam = Math.max(1, Math.floor(getContainerMemoryBytes() / (768 * 1024 * 1024)));
  if (raw === 'auto' || raw === 'max') {
    return Math.max(1, Math.min(16, cpuCount, maxByRam));
  }
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 1) return 1;
  return Math.max(1, Math.min(Math.floor(numeric), cpuCount, maxByRam));
}

async function seedEmptyDemo(instance: string) {
  const enabled = process.env.NYAYAFLOW_SEED_DEMO;
  const localDev = process.env.NODE_ENV !== 'production' && !persistence.isSharedDbEnabled &&
    !process.env.K_SERVICE && !process.env.RAILWAY_ENVIRONMENT && !process.env.RENDER;
  if (!(enabled === 'true' || (!enabled && localDev)) || globalStore.snapshot || globalStore.grievances.size) return;

  if (persistence.isSharedDbEnabled) {
    // Only a transactional PostgreSQL writer may initialize a shared demo.
    if (!persistence.postgresPoolEnabled || !(await pgRepository.tryAcquireLease('initial_seed', instance, 60))) return;
    if (await persistence.hasAnyPersistedGrievances()) return;
  }
  await seedGrievancesFromDataset(globalStore);
}

function isHealthOrMetricsPath(reqPath: string): boolean {
  return (
    reqPath === '/health' ||
    reqPath === '/v1/health' ||
    reqPath === '/metrics' ||
    reqPath === '/v1/metrics' ||
    reqPath === '/healthz'
  );
}

function isBootstrapReadPath(reqPath: string): boolean {
  return (
    isHealthOrMetricsPath(reqPath) ||
    reqPath === '/auth/config' ||
    reqPath === '/v1/auth/config' ||
    reqPath === '/auth/me' ||
    reqPath === '/v1/auth/me' ||
    reqPath === '/categories' ||
    reqPath === '/v1/categories' ||
    reqPath === '/departments' ||
    reqPath === '/v1/departments'
  );
}

export async function startWorkerServer(activeWorkers = 1): Promise<{
  httpServer: http.Server;
  shutdown: (signal: string) => void;
}> {
  runtimeMetrics.workerCount = activeWorkers;
  const isDevPreview =
    process.env.npm_lifecycle_event === 'dev' ||
    Boolean(process.env.K_SERVICE?.startsWith('ais-dev-'));
  const isAiStudioRuntime = Boolean(process.env.K_SERVICE?.startsWith('ais-'));

  if (process.env.NODE_ENV === 'production' && !isDevPreview) {
    const env = process.env;
    const missingAuthSecrets =
      (env.SUPABASE_JWT_SECRET?.trim() || env.NYAYAFLOW_AUTH_SECRET?.trim() || '').length < 32 ||
      !env.NYAYAFLOW_ADMIN_EMAIL?.trim() ||
      (env.NYAYAFLOW_ADMIN_PASSCODE?.trim() || '').length < 12;
    if (env.NYAYAFLOW_AUTH_REQUIRED === 'false' || (missingAuthSecrets && !isAiStudioRuntime)) {
      throw Error(
        'Production requires authentication, a persistent signing secret (32+ characters), NYAYAFLOW_ADMIN_EMAIL and NYAYAFLOW_ADMIN_PASSCODE (12+ characters).'
      );
    }
    if (missingAuthSecrets && isAiStudioRuntime) {
      console.warn(
        '[Auth] Running on AI Studio without preset NYAYAFLOW_AUTH_SECRET/NYAYAFLOW_ADMIN_PASSCODE; first-run admin setup remains active.'
      );
    }
    const sqliteClusterAllowed =
      persistence.mode === 'sqlite' || process.env.NYAYAFLOW_SQLITE_PRIMARY === 'true';
    if (
      (persistence.mode === 'memory' &&
        (process.env.NYAYAFLOW_PERSISTENCE === 'memory' ||
          !persistence.fallbackToSqlite('Defaulting to workspace SQLite for production session'))) ||
      (activeWorkers > 1 && !pgRepository.isEnabled && !sqliteClusterAllowed)
    ) {
      throw Error('Use persistent storage and a PostgreSQL pool for multiple writers.');
    }
  }

  const isDevStartup =
    isDevPreview ||
    (process.env.NODE_ENV !== 'production' &&
      process.env.NYAYAFLOW_REQUIRE_SHARED_DB !== 'true') ||
    (isAiStudioRuntime && process.env.NYAYAFLOW_REQUIRE_SHARED_DB !== 'true');
  const withDevTimeout = <T,>(promise: Promise<T>, label: string): Promise<T> =>
    isDevStartup
      ? Promise.race([
          promise,
          new Promise<T>((_, reject) =>
            setTimeout(() => reject(new Error(`${label} timed out after 1500ms`)), 1500).unref()
          ),
        ])
      : promise;

  const [,database]=await Promise.allSettled([
    withDevTimeout(redisEngine.connect(), 'Redis connect'),
    withDevTimeout(pgRepository.ensureReady(), 'PostgreSQL readiness check'),
  ]);
  const sharedDbUnavailable =
    persistence.status === 'misconfigured' ||
    (persistence.isSharedDbEnabled &&
      (!persistence.postgresPoolEnabled || database.status !== 'fulfilled' || !database.value));
  if (sharedDbUnavailable) {
    if (
      !isDevStartup ||
      !persistence.fallbackToSqlite(
        'Configured shared PostgreSQL pool is unavailable in development'
      )
    ) {
      throw Error(
        'A ready PostgreSQL pool is required for shared workflow persistence. Set DATABASE_URL, PGBOUNCER_URL or SUPABASE_DB_URL, or choose SQLite for a local session.'
      );
    }
  }

  const replicaMarker =
    process.env.RAILWAY_REPLICA_ID?.trim() ||
    process.env.K_REVISION?.trim() ||
    process.env.RENDER_INSTANCE_ID?.trim() ||
    process.env.RAILWAY_ENVIRONMENT?.trim() ||
    '';
  const instanceHolderId = `${replicaMarker || os.hostname()}:${process.pid}`;

  // Subscribe to Redis Pub/Sub zero-reboot hot config reloads across all workers
  const unsubConfigReload = redisEngine.isReady
    ? await withDevTimeout(
        redisEngine.subscribeConfigReload(() => {
          void (async () => {
            const snap = await pgRepository.fetchPolicySnapshot();
            if (!globalStore.snapshot && snap && snap.categories.length > 0) {
              globalStore.categories.clear();
              for (const cat of snap.categories) {
                globalStore.categories.set(cat.category_id, cat);
              }
              globalStore.markMutated('policy_hot_reload', { version: snap.config_version });
            }
          })();
        }),
        'Redis config subscribe'
      ).catch(() => () => {})
    : () => {};

  // Invalidate local delta-sync throttle when peer workers/replicas commit state changes
  const unsubStateMutation = redisEngine.isReady
    ? await withDevTimeout(
        redisEngine.subscribeStateMutation((ev) => {
          if (ev.originPid !== process.pid || Boolean(replicaMarker)) {
            globalStore.invalidateDeltaSyncCache();
          }
        }),
        'Redis state subscribe'
      ).catch(() => () => {})
    : () => {};

  const hydratedCount = await globalStore.hydrateFromPersistence();
  if (persistence.postgresPoolEnabled) {
    await userService.syncFromPostgres();
  }
  if (activeWorkers > 1 && pgRepository.isEnabled && !process.env.PG_POOL_MAX?.trim()) {
    const safePoolMax = Math.max(2, Math.floor(40 / activeWorkers));
    const pgPool = (pgRepository as unknown as { pool?: { options?: { max?: number } } }).pool;
    if (pgPool?.options && typeof pgPool.options.max === 'number' && pgPool.options.max > safePoolMax) {
      pgPool.options.max = safePoolMax;
    }
  }
  const isPrimaryWorker = process.env.NYAYAFLOW_PRIMARY_WORKER !== 'false';
  if (hydratedCount === 0 && isPrimaryWorker) await seedEmptyDemo(instanceHolderId);

  const app = express();
  app.disable('x-powered-by');
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.K_SERVICE ||
    process.env.RENDER ||
    process.env.RAILWAY_ENVIRONMENT
  ) {
    app.set('trust proxy', 1);
  }
  app.use(securityHeaders);
  app.use(createMetricsMiddleware());

  // Adaptive load shedding sits BEFORE JSON body parsing to drop district-surge overflow cleanly
  const maxInFlight = Math.max(10, Number(process.env.NYAYAFLOW_MAX_INFLIGHT) || 110);
  const maxLagMs = Math.max(
    25,
    Number(process.env.NYAYAFLOW_MAX_LAG_MS) || (isDevPreview ? 5000 : 140)
  );
  app.use(
    '/api',
    createLoadShedder({
      maxInFlight,
      maxEventLoopLagMs: maxLagMs,
      skip: (req) => req.method === 'GET' && isBootstrapReadPath(req.path),
    })
  );

  const generalApiLimiter = createRateLimiter({
    windowMs: 60_000,
    max: Number(process.env.NYAYAFLOW_RATE_LIMIT_MAX) || 300,
    keyPrefix: 'api',
    skip: (req) => isHealthOrMetricsPath(req.path) || req.path === '/webhooks/telegram' || req.path === '/v1/webhooks/telegram',
  });
  const expensiveApiLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 60,
    keyPrefix: 'ai-sim',
  });

  app.use('/api', generalApiLimiter);

  const largeJsonParser = express.json({ limit: '10mb' });
  const defaultJsonParser = express.json({ limit: '2mb' });
  const largePayloadPaths = [
    '/api/v1/intake/audio',
    '/api/intake/audio',
    '/api/v1/intelligence/verify-image',
    '/api/intelligence/verify-image',
    '/api/v1/officer/grievances/:id/verify-evidence',
    '/api/officer/grievances/:id/verify-evidence',
    '/api/v1/grievances',
    '/api/grievances',
  ];
  for (const routePath of largePayloadPaths) {
    app.use(routePath, largeJsonParser);
  }
  app.use(defaultJsonParser);

  const expensivePaths = [
    '/api/v1/intake/draft',
    '/api/intake/draft',
    '/api/v1/intake/audio',
    '/api/intake/audio',
    '/api/v1/tts',
    '/api/tts',
    '/api/v1/intelligence/verify-image',
    '/api/intelligence/verify-image',
    '/api/v1/demo/scenario',
    '/api/demo/scenario',
    '/api/v1/safety-proof',
    '/api/safety-proof',
  ];
  for (const routePath of expensivePaths) {
    app.use(routePath, expensiveApiLimiter);
  }

  const apiRouter = createApiRouter();
  app.use('/api/v1', apiRouter);
  app.use('/api', apiRouter);
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
  });
  app.use(
    '/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const statusCandidate =
        typeof err === 'object' && err !== null && 'status' in err
          ? (err as { status?: unknown }).status
          : undefined;
      const typeCandidate =
        typeof err === 'object' && err !== null && 'type' in err
          ? (err as { type?: unknown }).type
          : undefined;

      if (statusCandidate === 413 || typeCandidate === 'entity.too.large') {
        res.status(413).json({ error: 'Request payload is too large.' });
        return;
      }
      if (statusCandidate === 400 && typeCandidate === 'entity.parse.failed') {
        res.status(400).json({ error: 'Malformed JSON request body.' });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Internal server error';
      if(res.headersSent){_next(err);return;}
      if(/^(Concurrent case update|Open cases changed|Policy (already )?changed)/.test(msg)){
        res.status(409).json({error:'Record changed. Refresh before trying again.'});return;
      }
      res.status(500).json({ error: 'Unable to complete the request.' });
    }
  );
  app.get('/healthz', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      pid: process.pid,
      workers: activeWorkers,
      redis: redisEngine.isReady ? 'connected' : 'standalone',
      postgres: persistence.postgresPoolEnabled ? 'pool_ready' : 'standalone',
    });
  });

  const httpServer = http.createServer(app);
  // Prevent proxy/ALB 502 races and support long-lived SSE / WS connections safely
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.requestTimeout = 120_000;

  // The server bundles and seed data live outside the HTTP document root.
  const distDir = path.resolve('dist/client');
  const distIndex = path.join(distDir, 'index.html');
  const isProd =
    process.env.npm_lifecycle_event !== 'dev' &&
    process.env.NODE_ENV !== 'development' &&
    (process.env.NODE_ENV === 'production' ||
      Boolean(process.env.K_SERVICE) ||
      Boolean(process.env.RAILWAY_ENVIRONMENT)) &&
    fs.existsSync(distIndex);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true' || Boolean(process.env.K_SERVICE);
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : { server: httpServer },
        ...(disableHmr ? { watch: null } : {}),
      },
      appType: 'spa',
    });
    if (disableHmr) {
      const noHmrViteClientModule = [
        'const sheetsMap = new Map();',
        'if (typeof document !== "undefined") {',
        '  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {',
        '    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);',
        '  });',
        '}',
        'export function updateStyle(id, content) {',
        '  if (typeof document === "undefined") return;',
        '  let style = sheetsMap.get(id);',
        '  if (!style) {',
        '    style = document.createElement("style");',
        '    style.setAttribute("type", "text/css");',
        '    style.setAttribute("data-vite-dev-id", id);',
        '    style.textContent = content;',
        '    document.head.appendChild(style);',
        '    sheetsMap.set(id, style);',
        '  } else if (style.textContent !== content) {',
        '    style.textContent = content;',
        '  }',
        '}',
        'export function removeStyle(id) {',
        '  const style = sheetsMap.get(id);',
        '  if (style && style.parentNode) {',
        '    style.parentNode.removeChild(style);',
        '  }',
        '  sheetsMap.delete(id);',
        '}',
        'export function createHotContext() {',
        '  return {',
        '    data: {},',
        '    accept() {},',
        '    acceptExports() {},',
        '    dispose() {},',
        '    prune() {},',
        '    invalidate() {},',
        '    on() {},',
        '    off() {},',
        '    send() {},',
        '    decline() {},',
        '  };',
        '}',
        'export function injectQuery(url, queryToInject) {',
        '  if (!url || (url[0] !== "." && url[0] !== "/")) return url;',
        '  const pathname = url.replace(/[?#].*$/, "");',
        '  const { search, hash } = new URL(url, "http://vite.dev");',
        '  return `${pathname}?${queryToInject}${search ? `&${search.slice(1)}` : ""}${hash || ""}`;',
        '}',
        'export class ErrorOverlay {}',
        '',
      ].join('\n');
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).send(noHmrViteClientModule);
      });
    }
    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(distDir, {
        index: false,
        maxAge: '1h',
        etag: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, must-revalidate');
      res.sendFile(distIndex);
    });
  }

  const liveVoice = attachLiveVoiceWebSocket(httpServer);

  const argv = process.argv.slice(2);
  let cliPort = 0;
  let cliHost = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      cliPort = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      cliPort = Number(arg.slice('--port='.length));
    } else if (arg === '--host' && argv[i + 1]) {
      cliHost = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--host=')) {
      cliHost = arg.slice('--host='.length);
    } else if (/^\d{2,5}$/.test(arg) && cliPort === 0) {
      cliPort = Number(arg);
    } else if ((arg === '0.0.0.0' || arg === '127.0.0.1' || arg === 'localhost') && !cliHost) {
      cliHost = arg;
    }
  }
  const npmPort = Number(process.env.npm_config_port);
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT);
  const portConflictsWithNginx =
    Boolean(nginxPort && envPort === nginxPort) ||
    (Boolean(defaultAppPort) && envPort !== defaultAppPort && envPort === 8080);
  const PORT =
    Number.isFinite(cliPort) && cliPort > 0
      ? cliPort
      : Number.isFinite(npmPort) && npmPort > 0
      ? npmPort
      : envPort && !portConflictsWithNginx
      ? envPort
      : defaultAppPort || 3000;
  const HOST = cliHost || process.env.npm_config_host || process.env.NYAYAFLOW_HOST?.trim() || '0.0.0.0';
  let shutdownFn: (signal: string) => void = () => {};

  await new Promise<void>((resolve) => {
    httpServer.listen(PORT, HOST, () => {
      const listenBanner = `NyayaFlow server running on http://${HOST}:${PORT} (mode=${isProd ? 'production' : 'development'}, persistence=${persistence.mode}, redis=${redisEngine.isReady ? 'on' : 'off'}, pg=${persistence.postgresPoolEnabled ? 'on' : 'off'}, workers=${activeWorkers}, pid=${process.pid})`;
      console.log(listenBanner);
      try {
        fs.appendFileSync('/tmp/nyayaflow-dev-startup.log', `[${new Date().toISOString()}] listen ${listenBanner}\n`);
      } catch {
        // Ignore non-fatal log write failure
      }
      const telegramBot = isPrimaryWorker ? startTelegramBot(globalStore) : { stop: () => {} };
      if (isPrimaryWorker) {
        const isClusterChild = activeWorkers > 1 && !persistence.isSharedDbEnabled;
        persistence.startBackgroundWorkers({
          outbox_fanout: outboxJob(globalStore),
        }, { runSync: !isClusterChild, runJobs: true });
      }
      const deliveryTimer = isPrimaryWorker && persistence.postgresPoolEnabled
        ? setInterval(() => void drainSharedOutbox(globalStore), 10_000) : undefined;
      deliveryTimer?.unref();
      const sweep=isPrimaryWorker?setInterval(async()=>{
        try{
          if(persistence.postgresPoolEnabled&&!(await pgRepository.tryAcquireLease('workflow-clock',instanceHolderId,55)))return;
          await globalStore.syncFromSharedDbIfStale();
          if(writingCases() || globalStore.autonomyMode === 'READ_ONLY')return;
          const evaluate = () => persistence.runInTransactionAsync(()=>{
            const now=globalStore.getEffectiveNowIso();
            tick(globalStore,now);refreshRisk(globalStore,now);
          });
          if (globalStore.demoClockOffsetHours) await persistence.withoutLiveDelivery(evaluate);
          else await evaluate();
        }catch{console.warn('Workflow sweep failed; retrying next minute');}
      },60000):undefined;
      sweep?.unref();

      let shuttingDown = false;
      shutdownFn = (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`NyayaFlow worker pid=${process.pid} draining cleanly (${signal}, activeWs=${liveVoice.activeConnections()})...`);
        telegramBot.stop();
        clearInterval(deliveryTimer);
        clearInterval(sweep);
        unsubConfigReload();
        unsubStateMutation();

        const finalizeShutdown = () => {
          void Promise.race([
            Promise.allSettled([
              persistence.stopBackgroundWorkers(2500),
              persistence.flushAsync(),
            ]),
            new Promise((r) => setTimeout(r, 2500)),
          ]).finally(() => {
            void Promise.allSettled([redisEngine.close(), pgRepository.close()]).finally(() => {
              persistence.close();
              process.exit(0);
            });
          });
        };

        // Wait up to 25s for active live voice calls & HTTP requests before forcing close
        const graceMs = liveVoice.activeConnections() > 0 ? 25_000 : 5_000;
        const forceTimer = setTimeout(() => {
          liveVoice.closeAll();
          finalizeShutdown();
        }, graceMs);
        forceTimer.unref();

        httpServer.close(() => {
          clearTimeout(forceTimer);
          finalizeShutdown();
        });
      };

      process.once('SIGTERM', () => shutdownFn('SIGTERM'));
      process.once('SIGINT', () => shutdownFn('SIGINT'));
      resolve();
    });
  });

  return { httpServer, shutdown: shutdownFn };
}
