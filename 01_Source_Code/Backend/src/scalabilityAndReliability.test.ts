import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import { DenseVectorManager } from './agents/denseVectorIndex.ts';
import { evaluateProactiveSlaRisk } from './agents/incidentAndSla.ts';
import { computeDeterministicConfidence } from './controlPlane/confidenceCalibrator.ts';
import { NyayaFlowPersistence } from './db/persistence.ts';
import { NyayaFlowStore } from './db/store.ts';
import { RuntimeMetricsCollector, runtimeMetrics } from './observability/runtimeMetrics.ts';
import { createLoadShedder } from './security/hardening.ts';
import type { CategoryMaster, EvidencePhotoRecord, Grievance } from '../../Other_Files/shared/types.ts';

test('SQLite transaction batching persists category mutations, autonomy mode, and evidence photos across restart', async () => {
  const tmpFile = path.join(process.cwd(), `nyayaflow-scale-${Date.now()}.sqlite`);
  try {
    const db1 = new NyayaFlowPersistence({ forceMode: 'sqlite', sqlitePath: tmpFile });
    assert.equal(db1.mode, 'sqlite');

    const cat: CategoryMaster = {
      category_id: 'C009',
      category: 'Street Lighting',
      subcategory: 'Outage',
      responsible_department_id: 'D005',
      responsible_department: 'Electricity Distribution Department',
      default_assignee: 'AE Streetlight',
      default_priority: 'MEDIUM',
      sla_days: 3,
      sensitive: true,
      identity_hiding: true,
      auto_resolution_allowed: false,
      policy_version: 2,
      policy_note: 'Test override persisted',
    };

    const photo: EvidencePhotoRecord = {
      grievance_id: 'GRV-PHOTO-1',
      mime: 'image/png',
      size_bytes: 1200,
      sha256: 'abc123def456',
      clean_base64: Buffer.from('png-bytes').toString('base64'),
      uploaded_at: '2026-12-01T10:00:00.000Z',
    };

    const ok = db1.runInTransaction(() => {
      db1.persistCategory(cat);
      db1.persistAutonomyMode('ASK_ALWAYS');
      db1.persistEvidencePhoto(photo);
      return true;
    });
    assert.equal(ok, true);
    const stats = db1.getMetricsStats();
    assert.ok(stats.sqlite_transactions >= 1);
    assert.ok(stats.sqlite_writes >= 3);
    db1.close();

    const db2 = new NyayaFlowPersistence({ forceMode: 'sqlite', sqlitePath: tmpFile });
    const loaded = await db2.loadAll();
    assert.equal(loaded.categories.length, 1);
    assert.equal(loaded.categories[0].sensitive, true);
    assert.equal(loaded.categories[0].policy_version, 2);
    assert.equal(loaded.autonomyMode, 'ASK_ALWAYS');
    assert.equal(loaded.evidencePhotos.length, 1);
    assert.equal(loaded.evidencePhotos[0].sha256, 'abc123def456');
    db2.close();
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpFile + suffix)) fs.unlinkSync(tmpFile + suffix);
    }
  }
});

test('SLA evaluation treats nowMs === dueMs as SLA_BREACHED and uses conditional remaining duration for survivors', () => {
  const grievance = {
    id: 'GRV-SLA-1',
    category_id: 'C009',
    status: 'PENDING_HUMAN_REVIEW',
    submitted_at: '2026-12-01T00:00:00.000Z',
    due_at: '2026-12-04T00:00:00.000Z', // 72h window
  } as unknown as Grievance;

  // Exact due timestamp boundary -> SLA_BREACHED
  const atBoundary = evaluateProactiveSlaRisk({
    grievance,
    category: { sla_days: 3 } as CategoryMaster,
    p75Hours: 48,
    effectiveNowIso: '2026-12-04T00:00:00.000Z',
  });
  assert.equal(atBoundary?.alert_type, 'SLA_BREACHED');

  // Conditional survivor horizon: 50h elapsed (22h remaining to 72h). Unconditional P75=48h has already passed,
  // but surviving historical cases finished at 90h -> remaining (90 - 50 = 40h > 22h) -> PROACTIVE_SLA_RISK!
  const conditionalRisk = evaluateProactiveSlaRisk({
    grievance,
    category: { sla_days: 3 } as CategoryMaster,
    p75Hours: 48,
    effectiveNowIso: '2026-12-03T02:00:00.000Z', // 50h elapsed (<75% of 72h)
    historicalDurations: [20, 30, 48, 90],
  });
  assert.equal(conditionalRisk?.alert_type, 'PROACTIVE_SLA_RISK');
});

test('Confidence calibrator enforces fail-closed <= 0.72 cap when zero lexical grounding exists', () => {
  const categories: CategoryMaster[] = [
    {
      category_id: 'C009',
      category: 'Street Lighting and Electricity',
      subcategory: 'Streetlight outage',
      responsible_department_id: 'D005',
      responsible_department: 'Electricity Distribution Department',
      default_assignee: 'AE Streetlight',
      default_priority: 'MEDIUM',
      sla_days: 3,
      sensitive: false,
      identity_hiding: false,
      auto_resolution_allowed: true,
      policy_version: 1,
      policy_note: 'Routine',
    },
  ];

  // Perfect taluka, locality, completeness, and vector score — yet unrelated gibberish text has zero hits on C009
  const calibrated = computeDeterministicConfidence({
    rawText: 'Completely unrelated statement about cricket tournament scheduling in town',
    normalizedEnglish: 'Cricket tournament schedule announcement without civic keywords',
    proposedCategoryId: 'C009',
    categories,
    taluka: 'Nanded',
    locality: 'Vazirabad',
    missingFields: [],
    topVectorSimilarity: 0.99,
  });

  assert.ok(
    calibrated.confidence <= 0.72,
    `Expected <= 0.72 fail-closed cap, got ${calibrated.confidence}`
  );
  assert.ok(calibrated.rationale.includes('cap=0.72'));
});

test('DenseVectorManager bounds dynamic cache eviction while preserving hist:* vectors', () => {
  const idx = new DenseVectorManager(async () => [], undefined, 3);
  idx.setVector('hist:H1', [1, 0, 0], true);
  idx.setVector('hist:H2', [0, 1, 0], true);
  idx.setVector('grv:G1', [0, 0, 1], true);
  idx.setVector('grv:G2', [1, 1, 0], true);
  idx.setVector('grv:G3', [0, 1, 1], true);

  assert.equal(idx.getCachedCount(), 3);
  assert.ok(idx.getVector('hist:H1'));
  assert.ok(idx.getVector('hist:H2'));
});

test('RuntimeMetricsCollector and adaptive load shedder track concurrency and emit 503 + Retry-After', () => {
  const collector = new RuntimeMetricsCollector();
  collector.recordRequestStart();
  collector.recordRequestEnd(200, 12.5);
  assert.equal(collector.totalRequests, 1);
  assert.equal(collector.status2xx, 1);
  assert.ok(collector.getRecentRps() >= 0.1);

  const snapshot = collector.getSnapshot({
    loadSheddingEnabled: true,
    maxInFlight: 100,
    maxEventLoopLagMs: 140,
    persistenceStats: { mode: 'sqlite', sqlite_writes: 4, sqlite_transactions: 1, avg_write_ms: 0.4 },
  });
  assert.equal(snapshot.http.latency_ms.p50, 12.5);
  assert.equal(snapshot.persistence.sqlite_transactions, 1);

  // Simulate transient overload on shared runtimeMetrics singleton and reset strictly in finally
  const shedder = createLoadShedder({
    enabled: true,
    maxInFlight: 10,
    maxEventLoopLagMs: 10_000,
    skip: (req) => req.path === '/health',
  });

  const savedInFlight = runtimeMetrics.inFlight;
  try {
    runtimeMetrics.inFlight = 25;
    let statusCode = 200;
    const headers: Record<string, string> = {};
    let body: { rule_id?: string } | null = null;
    let nextCalled = false;

    const fakeRes = {
      setHeader(k: string, v: string) {
        headers[k.toLowerCase()] = v;
        return this;
      },
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: { rule_id?: string }) {
        body = payload;
        return this;
      },
    } as unknown as Response;

    shedder({ path: '/v1/grievances' } as Request, fakeRes, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(statusCode, 503);
    assert.equal(headers['retry-after'], '2');
    assert.equal((body as { rule_id?: string } | null)?.rule_id, 'RULE_ADAPTIVE_LOAD_SHEDDING');

    // Exempt /health passes even during overload
    let healthNext = false;
    shedder({ path: '/health' } as Request, fakeRes, () => {
      healthNext = true;
    });
    assert.equal(healthNext, true);
  } finally {
    runtimeMetrics.inFlight = savedInFlight;
  }
});

test('NyayaFlowStore secondary indexes and SSE subscriber emit updates cleanly', () => {
  const store = new NyayaFlowStore();
  const seenEvents: string[] = [];
  const unsub = store.subscribeEvents((ev) => seenEvents.push(ev.type));
  const initialVer = store.mutationsVersion;

  store.markMutated('grievances', { id: 'GRV-SSE-1' });
  unsub();

  assert.equal(store.mutationsVersion, initialVer + 1);
  assert.deepEqual(seenEvents, ['grievances']);
  assert.ok(store.historyByCategory instanceof Map);
  assert.ok(store.grievancesByCategory instanceof Map);
  assert.ok(store.outboxByKey instanceof Map);
});

test('Multi-worker and multi-service numeric ID sharding avoids collisions and stays Telegram-compatible', () => {
  assert.equal(NyayaFlowStore.computeNodeShardPrefix({}), '');

  const prefixA = NyayaFlowStore.computeNodeShardPrefix({
    NYAYAFLOW_SERVICE_SHARD: '48',
    NYAYAFLOW_WORKER_ID: '1',
    NYAYAFLOW_ACTIVE_WORKERS: '48',
  });
  const prefixB = NyayaFlowStore.computeNodeShardPrefix({
    NYAYAFLOW_SERVICE_SHARD: '48',
    NYAYAFLOW_WORKER_ID: '48',
    NYAYAFLOW_ACTIVE_WORKERS: '48',
  });
  const prefixService2 = NyayaFlowStore.computeNodeShardPrefix({
    NYAYAFLOW_SERVICE_SHARD: '49',
    NYAYAFLOW_WORKER_ID: '1',
    NYAYAFLOW_ACTIVE_WORKERS: '48',
  });

  assert.ok(/^\d{4}$/.test(prefixA));
  assert.notEqual(prefixA, prefixB);
  assert.notEqual(prefixA, prefixService2);

  const savedEnv = {
    NYAYAFLOW_SERVICE_SHARD: process.env.NYAYAFLOW_SERVICE_SHARD,
    NYAYAFLOW_WORKER_ID: process.env.NYAYAFLOW_WORKER_ID,
    NYAYAFLOW_ACTIVE_WORKERS: process.env.NYAYAFLOW_ACTIVE_WORKERS,
  };
  try {
    process.env.NYAYAFLOW_SERVICE_SHARD = '48';
    process.env.NYAYAFLOW_ACTIVE_WORKERS = '48';
    process.env.NYAYAFLOW_WORKER_ID = '1';
    const worker1 = new NyayaFlowStore();

    process.env.NYAYAFLOW_WORKER_ID = '12';
    const worker12 = new NyayaFlowStore();

    const g1 = worker1.nextGrievanceId();
    const g12 = worker12.nextGrievanceId();
    assert.notEqual(g1, g12);
    assert.match(g1, /^GRV-\d{4}-\d+$/i);
    assert.match(g12, /^GRV-\d{4}-\d+$/i);
    assert.notEqual(worker1.nextIncidentId(), worker12.nextIncidentId());
    assert.notEqual(worker1.nextApprovalId(), worker12.nextApprovalId());
  } finally {
    if (savedEnv.NYAYAFLOW_SERVICE_SHARD === undefined) delete process.env.NYAYAFLOW_SERVICE_SHARD;
    else process.env.NYAYAFLOW_SERVICE_SHARD = savedEnv.NYAYAFLOW_SERVICE_SHARD;

    if (savedEnv.NYAYAFLOW_WORKER_ID === undefined) delete process.env.NYAYAFLOW_WORKER_ID;
    else process.env.NYAYAFLOW_WORKER_ID = savedEnv.NYAYAFLOW_WORKER_ID;

    if (savedEnv.NYAYAFLOW_ACTIVE_WORKERS === undefined) delete process.env.NYAYAFLOW_ACTIVE_WORKERS;
    else process.env.NYAYAFLOW_ACTIVE_WORKERS = savedEnv.NYAYAFLOW_ACTIVE_WORKERS;
  }
});

test('DualEngineRouter executes Tier-0 deterministic bypass and builds byte-stable prefix prompt', async () => {
  const {
    buildFrozenPrefixSystemPrompt,
    resolveNandedTalukaFromGps,
    tryTier0DeterministicBypass,
  } = await import('./llm/dualEngineRouter.ts');

  assert.equal(resolveNandedTalukaFromGps(19.1663, 77.3104), 'Nanded');
  assert.equal(resolveNandedTalukaFromGps(19.61, 78.05), 'Kinwat');
  assert.equal(resolveNandedTalukaFromGps(19.8, 78.05), 'Mahur');
  assert.equal(resolveNandedTalukaFromGps(19, 77), null);
  assert.equal(resolveNandedTalukaFromGps(12.97, 77.59), null);

  const store = new NyayaFlowStore();
  const categories = Array.from(store.categories.values());
  const bypass = tryTier0DeterministicBypass({
    text: 'Streetlight outage near school lane',
    explicitCategoryId: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    hasImage: false,
    categories,
  });
  assert.ok(bypass);
  assert.equal(bypass.bypassed_llm, true);
  assert.equal(bypass.proposed_category_id, 'C009');
  assert.ok(bypass.confidence >= 0.82);
  const unknownLocality = tryTier0DeterministicBypass({
    text: 'Broken light', explicitCategoryId: 'C009', taluka: 'नांदेड', categories,
  });
  assert.equal(unknownLocality?.taluka, 'Nanded');
  assert.equal(unknownLocality?.locality, 'Unspecified');
  assert.deepEqual(unknownLocality?.missing_fields, ['locality']);

  // Image attachments must NOT bypass multimodal vision triage
  const noBypassWithImage = tryTier0DeterministicBypass({
    text: 'Streetlight broken',
    explicitCategoryId: 'C009',
    taluka: 'Nanded',
    hasImage: true,
    categories,
  });
  assert.equal(noBypassWithImage, null);

  const p1 = buildFrozenPrefixSystemPrompt(categories);
  const p2 = buildFrozenPrefixSystemPrompt(categories);
  assert.equal(p1, p2);
  assert.ok(p1.includes('Kinwat'));
});

test('Image validator strips JPEG EXIF metadata, computes 64-bit pHash, and signs R2 SigV4 upload URLs', async () => {
  const {
    computeImagePerceptualHash,
    createPresignedUploadUrl,
    stripExifMetadata,
    validateUploadedImage,
  } = await import('./controlPlane/imageValidator.ts');

  // Construct valid minimal JPEG: SOI + APP1 (EXIF payload) + SOF0/SOS + body + EOI
  const soi = Buffer.from([0xff, 0xd8]);
  const app1Body = Buffer.from('Exif\0\0GPSLatitudeNanded19.16N', 'ascii');
  const app1Header = Buffer.alloc(4);
  app1Header[0] = 0xff;
  app1Header[1] = 0xe1;
  app1Header.writeUInt16BE(app1Body.length + 2, 2);
  const sosAndPayload = Buffer.from([0xff, 0xda, 0x00, 0x08, ...new Array(80).fill(0x42), 0xff, 0xd9]);
  const jpegWithExif = Buffer.concat([soi, app1Header, app1Body, sosAndPayload]);

  const stripped = stripExifMetadata(jpegWithExif, 'image/jpeg');
  assert.equal(stripped.stripped, true);
  assert.ok(!stripped.cleanBuffer.toString('ascii').includes('GPSLatitudeNanded'));

  const validated = validateUploadedImage(jpegWithExif.toString('base64'), 'image/jpeg');
  assert.equal(validated.ok, true);
  if (validated.ok) {
    assert.equal(validated.exifStripped, true);
    assert.match(validated.phash, /^[0-9a-f]{16}$/);
    assert.equal(validated.phash, computeImagePerceptualHash(Buffer.from(validated.cleanBase64, 'base64')));
  }

  const presigned = createPresignedUploadUrl({
    objectKey: 'evidence/2026-12-20/photo.webp',
    contentType: 'image/webp',
    env: {
      R2_ENDPOINT: 'https://account123.r2.cloudflarestorage.com',
      R2_BUCKET: 'nyayaflow-evidence',
      R2_ACCESS_KEY_ID: 'test-access-key',
      R2_SECRET_ACCESS_KEY: 'test-secret-key',
      R2_PUBLIC_URL: 'https://media.nyayaflow.in',
    } as unknown as NodeJS.ProcessEnv,
  });
  assert.equal(presigned.configured, true);
  assert.ok(presigned.upload_url?.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
  assert.ok(presigned.upload_url?.includes('X-Amz-Signature='));
  assert.equal(presigned.public_url, 'https://media.nyayaflow.in/evidence/2026-12-20/photo.webp');
});

test('Telegram webhook secret verification and RedisEngine local fallbacks prevent duplicates', async () => {
  const { verifyTelegramWebhookSecret } = await import('./integrations/telegramBot.ts');
  const { RedisEngine } = await import('./cache/redisEngine.ts');
  const { resolveClusterWorkerCount } = await import('./appServer.ts');

  assert.equal(verifyTelegramWebhookSecret('secret-token-123', 'secret-token-123'), true);
  assert.equal(verifyTelegramWebhookSecret('wrong-token', 'secret-token-123'), false);
  assert.equal(verifyTelegramWebhookSecret(undefined, 'secret-token-123'), false);

  const redis = new RedisEngine({});
  assert.equal(redis.isConfigured, false);

  const firstAcquire = await redis.acquireIdempotency('idem-nanded-1');
  assert.equal(firstAcquire.status, 'ACQUIRED');
  const secondAcquire = await redis.acquireIdempotency('idem-nanded-1');
  assert.equal(secondAcquire.status, 'DUPLICATE_PENDING');
  await redis.resolveIdempotency('idem-nanded-1', { id: 'GRV-2026-1001' });
  const thirdAcquire = await redis.acquireIdempotency('idem-nanded-1');
  assert.equal(thirdAcquire.status, 'DUPLICATE_COMPLETED');
  assert.equal(thirdAcquire.cachedResponse?.id, 'GRV-2026-1001');

  const p1 = await redis.checkAndMarkPhotoHash('a1b2c3d4e5f60708', 'GRV-2026-1001');
  assert.equal(p1.duplicateOfTicketId, null);
  const p2 = await redis.checkAndMarkPhotoHash('a1b2c3d4e5f60708', 'GRV-2026-1002');
  assert.equal(p2.duplicateOfTicketId, 'GRV-2026-1001');

  assert.equal(await redis.markTelegramUpdateSeen(99001), true);
  assert.equal(await redis.markTelegramUpdateSeen(99001), false);

  let loaderCalls = 0;
  const s1 = await redis.getSingleFlightStats('district', async () => {
    loaderCalls += 1;
    return { total: 42 };
  });
  const s2 = await redis.getSingleFlightStats('district', async () => {
    loaderCalls += 1;
    return { total: 99 };
  });
  assert.equal(loaderCalls, 1);
  assert.equal(s1.total, 42);
  assert.equal(s2.total, 42);

  assert.ok(resolveClusterWorkerCount({ WEB_CONCURRENCY: 'auto' } as unknown as NodeJS.ProcessEnv) >= 1);
});

test('Store isolates grievancesVersion from log/evidence churn and precomputes category durations', async () => {
  const { runGrievancePipeline } = await import('./agents/pipeline.ts');
  const { PgRepository } = await import('./db/pgRepository.ts');
  const { routeIntakeExtraction } = await import('./llm/dualEngineRouter.ts');

  const store = new NyayaFlowStore();
  const c003Durations = store.getHistoricalDurations('C003');
  assert.ok(Array.isArray(c003Durations));
  assert.ok(store.allHistoryDurations.length >= c003Durations.length);

  const vGrv0 = store.grievancesVersion;
  const vLog0 = store.logsVersion;
  store.markMutated('evidence', { grievance_id: 'GRV-TEST-1' });
  assert.equal(store.grievancesVersion, vGrv0);

  store.appendAuditLog({
    grievance_id: 'SYSTEM',
    actor: 'TEST',
    agent_name: 'TestAgent',
    model: 'deterministic-control-plane',
    confidence: 1,
    operation: 'test_log_version',
    policy_decision: 'ALLOW',
    rule_id: 'RULE_TEST',
    policy_version: 1,
    reasoning_summary: 'Isolated log bump',
    trace_id: 'TRC-TEST-1',
    span_json: {},
    result: 'OK',
  });
  assert.equal(store.logsVersion, vLog0 + 1);
  assert.equal(store.grievancesVersion, vGrv0);

  const preVec = store.tfidf.vectorize('Streetlight outage near Vazirabad Nanded road');
  const grv = await runGrievancePipeline(store, {
    original_text: 'वजीराबाद मध्ये पथदिवे बंद आहेत',
    normalized_english_query: 'Streetlight outage near Vazirabad Nanded road',
    language: 'mr',
    category_id: 'C009',
    taluka: 'Nanded',
    locality: 'Vazirabad',
    urgency: 'Medium',
    sentiment: 'Frustrated',
    confidence: 0.91,
    precomputed_query_vec: preVec,
    defer_db_persistence: true,
  });
  assert.equal(store.grievanceVectors.get(grv.id), preVec);
  assert.equal(store.grievancesVersion, vGrv0 + 1);

  const emptyPg = new PgRepository({});
  assert.deepEqual(
    await emptyPg.matchRecentTalukaGrievances({ queryEmbedding: [0.1, 0.2], taluka: 'Nanded' }),
    []
  );

  const categories = Array.from(store.categories.values());
  const multimodalFallback = await routeIntakeExtraction({
    text: 'मुदखेड मध्ये पाण्याची लाईन फुटली आहे',
    categories,
    hasImage: true,
    imageBase64: 'AAAA',
    imageMime: 'image/png',
    isOutbreakCluster: true,
  });
  assert.ok(multimodalFallback.proposed_category_id !== undefined);
  assert.equal(multimodalFallback.model_used, 'deterministic-local-fallback');
});

test('Generalizes accurately across unseen Marathi/Hindi/Hinglish/English Nanded complaints and dynamic categories', async () => {
  const { extractIntakeDeterministicFallback } = await import('./agents/geminiClient.ts');
  const { routeIntakeExtraction } = await import('./llm/dualEngineRouter.ts');
  const { resolveTelegramBotMode } = await import('./integrations/telegramBot.ts');
  const { getImageEngineInfo } = await import('./controlPlane/imageValidator.ts');
  const { runMaintenanceSweep } = await import('./worker.ts');

  const store = new NyayaFlowStore();
  const categories = Array.from(store.categories.values());

  // 1. Unseen complaints spanning uncovered Category Master rows & unseen Nanded localities
  const unseenCases = [
    {
      text: 'Kautha Ward 12 madhe ration dukan band ahe ani dhanya milat nahi',
      expectedTaluka: 'Nanded',
      expectedLocality: 'Kautha',
      expectedCat: 'C025',
    },
    {
      text: 'किनवट बस स्थानकावर प्रवाशांसाठी बस सुविधा व शेड तुटलेले आहे',
      expectedTaluka: 'Kinwat',
      expectedCat: 'C021',
    },
    {
      text: 'Farmers in Mukhed Narsi Village need irrigation canal maintenance before sowing',
      expectedTaluka: 'Mukhed',
      expectedLocality: 'Narsi Village',
      expectedCat: 'C023',
    },
    {
      text: 'तक्रार निवारण पेन्शन आणि शिष्यवृत्ती अर्ज दोन महिन्यांपासून प्रलंबित आहे देगलूर',
      expectedTaluka: 'Degloor',
      expectedCat: 'C019',
    },
    {
      text: 'Ardhapur मध्ये जन्म आणि उत्पन्न दाखला प्रमाणपत्र प्रलंबित आहे',
      expectedTaluka: 'Ardhapur',
      expectedCat: 'C013',
    },
    {
      text: 'नायगाव मध्ये जनावरांच्या उपचारासाठी पशुवैद्यकीय डॉक्टर उपलब्ध नाहीत',
      expectedTaluka: 'Naigaon',
      expectedCat: 'C024',
    },
    {
      text: 'Taroda Naka madhe rasta ani footpath tutlela ahe khup khadde padle',
      expectedTaluka: 'Nanded',
      expectedLocality: 'Taroda Naka',
    },
  ];

  for (const tc of unseenCases) {
    const ext = extractIntakeDeterministicFallback({ text: tc.text, categories });
    assert.equal(ext.taluka, tc.expectedTaluka, `Taluka mismatch for: ${tc.text}`);
    if (tc.expectedLocality) {
      assert.equal(ext.locality, tc.expectedLocality, `Locality mismatch for: ${tc.text}`);
    }
    if (tc.expectedCat) {
      assert.equal(ext.proposed_category_id, tc.expectedCat, `Category mismatch for: ${tc.text}`);
    } else {
      assert.ok(ext.proposed_category_id.startsWith('C0'), `Expected valid category for: ${tc.text}`);
    }
    assert.ok(ext.confidence >= 0.45 && ext.confidence <= 0.96);
  }

  // 2. Completely new hot-reloaded unseen category (dynamic without code changes)
  const customCategories = [
    ...categories,
    {
      category_id: 'C031',
      category: 'Solar Energy',
      subcategory: 'Solar Microgrid Battery Outage',
      responsible_department_id: 'D004',
      responsible_department: 'Rural Energy & Electricity Cell',
      default_assignee: 'Rural Energy - Duty Officer (Demo)',
      default_priority: 'HIGH' as const,
      sla_days: 2,
      sensitive: false,
      identity_hiding: false,
      auto_resolution_allowed: false,
      policy_version: 2,
      policy_note: 'Microgrid inverter and solar panel battery failure in remote hamlets',
    },
  ];
  const dynamicMatch = await routeIntakeExtraction({
    text: 'Mahur hamlet solar microgrid battery inverter failed completely',
    categories: customCategories,
  });
  assert.equal(dynamicMatch.proposed_category_id, 'C031');
  assert.equal(dynamicMatch.taluka, 'Mahur');

  // 3. Multi-worker Telegram webhook mode & worker maintenance sweep checks
  assert.equal(
    resolveTelegramBotMode({
      TELEGRAM_BOT_TOKEN: '1234567890:ABCDEF_MOCK_BOT_TOKEN_FOR_TEST',
      NYAYAFLOW_TELEGRAM_MODE: 'webhook',
    } as unknown as NodeJS.ProcessEnv),
    'webhook'
  );
  assert.equal(
    resolveTelegramBotMode({
      TELEGRAM_BOT_TOKEN: '1234567890:ABCDEF_MOCK_BOT_TOKEN_FOR_TEST',
    } as unknown as NodeJS.ProcessEnv),
    'polling'
  );
  const imgInfo = getImageEngineInfo();
  assert.ok(typeof imgInfo.active_engine === 'string');
  const sweep = await runMaintenanceSweep();
  assert.equal(sweep.escalated, 0);
});

test('POST /api/v1/intake/audio rescues spoken grievances via live fallbackTranscript and returns full draft', async () => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { createApiRouter } = await import('./routes.ts');
  const { signLocalJwt } = await import('./security/auth.ts');

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/v1', createApiRouter());

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

    const citizenToken = signLocalJwt({
      user_id: 'CIT-AUDIO-TEST',
      email: 'audio-citizen@example.com',
      full_name: 'Audio Tester',
      role: 'CITIZEN',
      taluka_id: null,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
    });
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${citizenToken}`,
    };

    // Unauthenticated voice intake must be rejected cleanly with 401
    const unauthResp = await fetch(`${baseUrl}/intake/audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fallbackTranscript: 'test' }),
    });
    assert.equal(unauthResp.status, 401);

    // Empty body should fail cleanly with 400 when authenticated
    const badResp = await fetch(`${baseUrl}/intake/audio`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(badResp.status, 400);

    // Real-world spoken Hinglish/Marathi voice capture with live browser caption fallback
    const savedKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const voiceResp = await fetch(`${baseUrl}/intake/audio`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          base64Audio: Buffer.from('mock-webm-opus-voice-clip').toString('base64'),
          mimeType: 'audio/webm;codecs=opus',
          language: 'mr',
          fallbackTranscript: 'मुदखेड मध्ये पाण्याची पाईपलाईन फुटली आहे आणि रस्ता पाण्याखाली गेला आहे',
        }),
      });
      assert.equal(voiceResp.status, 200);
      const data = (await voiceResp.json()) as {
        transcript: string;
        draft?: {
          proposed_category_id: string | null;
          taluka: string;
          proposed_department_id: string;
          readback_mr: string;
        };
        model_used: string;
      };
      assert.ok(data.transcript.includes('मुदखेड'));
      assert.ok(data.draft);
      assert.equal(data.draft.taluka, 'Mudkhed');
      assert.ok(data.draft.proposed_category_id);
      assert.ok(data.draft.readback_mr.includes('Mudkhed'));
    } finally {
      if (savedKey !== undefined) process.env.GEMINI_API_KEY = savedKey;
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
