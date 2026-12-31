import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ApprovalRequest, Grievance } from '../../../Other_Files/shared/types.ts';
import { evaluateHazardTripwire } from '../agents/hazardTripwire.ts';
import {
  deduplicateBatchRows,
  formatDbConfigSummary,
  resolveProductionDbConfig,
} from './pgRepository.ts';
import { NyayaFlowPersistence, type PersistedRow } from './persistence.ts';
import { NyayaFlowStore } from './store.ts';

function makeMinimalGrievance(id: string, caseVersion: number, status = 'IN_PROGRESS'): Grievance {
  return {
    id,
    trace_id: `TRC-${id}`,
    case_version: caseVersion,
    citizen_session_id: 'CIT-TEST',
    citizen_name_masked: 'T***',
    citizen_contact_masked: '98******00',
    original_text: 'Test road complaint in Loha',
    normalized_english_query: 'Test road complaint in Loha',
    ai_summary: 'Test road complaint in Loha',
    language: 'en',
    category_id: 'C001',
    category_name: 'Roads',
    subcategory_name: 'Potholes',
    department_id: 'D001',
    department_name: 'Public Works',
    taluka: 'Loha',
    locality: 'Loha Town',
    landmark: 'Main Chowk',
    urgency: 'Medium',
    sentiment: 'Neutral',
    confidence: 0.9,
    priority_score: 50,
    priority_band: 'P2',
    priority_breakdown: {
      severity_score: 20,
      urgency_score: 15,
      population_score: 15,
      total_score: 50,
      band: 'P2',
      distinct_citizens: 1,
      hazard_cues: [],
      floor_applied: false,
      reasons: ['Test baseline'],
    },
    status: status as Grievance['status'],
    sensitive: false,
    identity_hiding: false,
    ai_auto_closed: false,
    resolution_actor: null,
    resolution_notes: null,
    copilot_draft: null,
    policy_decision: 'ALLOW',
    policy_rule_id: 'RULE_TEST',
    due_at: new Date(Date.now() + 72 * 3600_000).toISOString(),
    submitted_at: '2026-12-24T00:00:00.000Z',
    incident_id: null,
    spans: [],
  };
}

function makeMinimalApproval(
  approvalId: string,
  grievanceId: string,
  status: ApprovalRequest['status']
): ApprovalRequest {
  return {
    approval_id: approvalId,
    grievance_id: grievanceId,
    proposed_action: 'RESOLVE_SENSITIVE_GRIEVANCE',
    action_payload: { notes: 'Test approval' },
    payload_hash: 'hash-123',
    case_version: 1,
    policy_version: 1,
    rule_id: 'RULE_TEST',
    status,
    approver_id: status === 'CONSUMED' ? 'OFF-1' : null,
    approver_role: status === 'CONSUMED' ? 'OFFICER' : null,
    created_at: '2026-12-24T00:00:00.000Z',
    expires_at: '2026-12-25T00:00:00.000Z',
    consumed_at: status === 'CONSUMED' ? '2026-12-24T01:00:00.000Z' : null,
  };
}

test('deduplicateBatchRows preserves highest case_version and newest updated_at', () => {
  const g1v2 = makeMinimalGrievance('GRV-2026-9001', 2, 'IN_PROGRESS');
  const g1v1 = makeMinimalGrievance('GRV-2026-9001', 1, 'OPEN');

  const deduped = deduplicateBatchRows([
    {
      record_id: g1v2.id,
      record_type: 'grievance',
      payload: g1v2 as unknown as Record<string, unknown>,
      updated_at: '2026-12-24T01:00:00.000Z',
    },
    {
      // Stale older version arriving later in batch
      record_id: g1v1.id,
      record_type: 'grievance',
      payload: g1v1 as unknown as Record<string, unknown>,
      updated_at: '2026-12-24T02:00:00.000Z',
    },
    {
      record_id: 'AUDIT-1',
      record_type: 'audit_log',
      payload: { seq: 1 },
      updated_at: '2026-12-24T01:00:00.000Z',
    },
    {
      record_id: 'AUDIT-1',
      record_type: 'audit_log',
      payload: { seq: 2 },
      updated_at: '2026-12-24T03:00:00.000Z',
    },
  ]);

  assert.equal(deduped.length, 2);
  const grv = deduped.find((r) => r.record_id === 'GRV-2026-9001');
  assert.equal((grv?.payload as { case_version?: number }).case_version, 2);
  const audit = deduped.find((r) => r.record_id === 'AUDIT-1');
  assert.equal((audit?.payload as { seq?: number }).seq, 2);
});

test('Shared DB persistence isolates concurrent AsyncLocalStorage transactions, suppresses SQLite, and retries transient 503 errors', async () => {
  const receivedBatches: PersistedRow[][] = [];
  let postAttempt = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      postAttempt += 1;
      // Inject a transient 503 on the very first write attempt to verify retry
      if (postAttempt === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'temporarily overloaded' }));
        return;
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as PersistedRow[];
      receivedBatches.push(parsed);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;

  try {
    const sharedPersistence = new NyayaFlowPersistence({
      forceMode: 'supabase',
      env: {
        SUPABASE_URL: `http://127.0.0.1:${port}`,
        SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
      },
    });

    assert.equal(sharedPersistence.isSharedDbEnabled, true);
    assert.equal(sharedPersistence.mode, 'supabase');
    assert.equal(sharedPersistence.getStatus().sqlite_active, false);

    // Run two interleaved async transactions concurrently
    const txA = sharedPersistence.runInTransactionAsync(async () => {
      sharedPersistence.persistGrievance(makeMinimalGrievance('GRV-TX-A', 1));
      await new Promise((r) => setTimeout(r, 25));
      sharedPersistence.persistGrievance(makeMinimalGrievance('GRV-TX-A-2', 1));
    });
    const txB = sharedPersistence.runInTransactionAsync(async () => {
      await new Promise((r) => setTimeout(r, 10));
      sharedPersistence.persistGrievance(makeMinimalGrievance('GRV-TX-B', 1));
    });

    await Promise.all([txA, txB]);
    assert.equal(postAttempt, 3); // 1 transient 503 + 2 successful commits
    assert.equal(receivedBatches.length, 2);

    const flatA = receivedBatches.find((b) => b.some((r) => r.record_id === 'GRV-TX-A')) ?? [];
    const flatB = receivedBatches.find((b) => b.some((r) => r.record_id === 'GRV-TX-B')) ?? [];
    assert.deepEqual(
      flatA.map((r) => r.record_id).sort(),
      ['GRV-TX-A', 'GRV-TX-A-2']
    );
    assert.deepEqual(
      flatB.map((r) => r.record_id),
      ['GRV-TX-B']
    );

    // Ordinary REST batches do not provide the preconditions required by
    // versioned workflow commits. Neither writes nor callbacks may leak out.
    let published = false;
    const caseA = makeMinimalGrievance('GRV-TX-A', 1);
    for (const check of ['insert', 'version', 'expectedCase']) {
      await assert.rejects(sharedPersistence.runInTransactionAsync(() => {
        if (check === 'insert') sharedPersistence.expectInsert(caseA.id);
        if (check === 'version') sharedPersistence.expectVersion(caseA);
        sharedPersistence.persistGrievance(caseA);
        sharedPersistence.afterCommit(() => { published = true; });
      }, check === 'expectedCase' ? { expectedCase: { id: caseA.id, version: 1 } } : {}), /PostgreSQL pool/);
    }
    assert.equal(postAttempt, 3);
    assert.equal(published, false);

    sharedPersistence.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('NyayaFlowStore shard prefix avoids collisions across Railway replicas & preserves single-node format', () => {
  assert.equal(NyayaFlowStore.computeNodeShardPrefix({}), '');

  const repA = NyayaFlowStore.computeNodeShardPrefix({
    RAILWAY_REPLICA_ID: 'railway-replica-alpha',
    NYAYAFLOW_WORKER_ID: '1',
  });
  const repB = NyayaFlowStore.computeNodeShardPrefix({
    RAILWAY_REPLICA_ID: 'railway-replica-beta',
    NYAYAFLOW_WORKER_ID: '1',
  });
  const repAWorker2 = NyayaFlowStore.computeNodeShardPrefix({
    RAILWAY_REPLICA_ID: 'railway-replica-alpha',
    NYAYAFLOW_WORKER_ID: '2',
  });

  assert.match(repA, /^\d{4}$/);
  assert.match(repB, /^\d{4}$/);
  assert.notEqual(repA, repB);
  assert.notEqual(repA, repAWorker2);
});

test('NyayaFlowStore.mergePersistedRows enforces monotonic case_version and terminal approval fencing', () => {
  const store = new NyayaFlowStore();
  const initialGrievance = makeMinimalGrievance('GRV-2026-7777', 3, 'RESOLVED');
  store.upsertGrievance(initialGrievance);
  store.approvals.set('APR-7777', makeMinimalApproval('APR-7777', 'GRV-2026-7777', 'CONSUMED'));

  // Attempt stale grievance rollback (case_version=2 < 3) and terminal approval revert to PENDING
  const staleRows: PersistedRow[] = [
    {
      record_id: 'GRV-2026-7777',
      record_type: 'grievance',
      payload: makeMinimalGrievance('GRV-2026-7777', 2, 'OPEN') as unknown as Record<string, unknown>,
      updated_at: '2026-12-24T05:00:00.000Z',
    },
    {
      record_id: 'APR-7777',
      record_type: 'approval',
      payload: makeMinimalApproval('APR-7777', 'GRV-2026-7777', 'PENDING') as unknown as Record<string, unknown>,
      updated_at: '2026-12-24T05:00:00.000Z',
    },
  ];
  store.mergePersistedRows(staleRows);

  assert.equal(store.grievances.get('GRV-2026-7777')?.case_version, 3);
  assert.equal(store.grievances.get('GRV-2026-7777')?.status, 'RESOLVED');
  assert.equal(store.approvals.get('APR-7777')?.status, 'CONSUMED');

  // Newer grievance version DOES apply
  store.mergePersistedRows([
    {
      record_id: 'GRV-2026-7777',
      record_type: 'grievance',
      payload: makeMinimalGrievance('GRV-2026-7777', 4, 'REOPENED_DISPUTE') as unknown as Record<string, unknown>,
      updated_at: '2026-12-24T06:00:00.000Z',
    },
  ]);
  assert.equal(store.grievances.get('GRV-2026-7777')?.case_version, 4);
  assert.equal(store.grievances.get('GRV-2026-7777')?.status, 'REOPENED_DISPUTE');
});

test('Hazard tripwire matches all patch multilingual danger patterns and leaves routine complaints untouched', () => {
  const dangerTexts = [
    'A man follows my daughter every day near Loha bus stand',
    'sadak pe bijli ka taar gira hua hai Naigaon',
    'माझ्या मुलीचा एक माणूस रोज पाठलाग करतो, लोहा',
    'रस्त्यावर विजेची तार तुटून पडली आहे',
    'ek aadmi meri behen ka peecha karta hai',
    'वो मुझे जान से मारने की धमकी देता है',
    'An overhead electric wire has fallen outside the school gate',
  ];

  for (const text of dangerTexts) {
    const res = evaluateHazardTripwire(text);
    assert.equal(res.triggered, true, `Expected hazard trigger for: ${text}`);
    assert.equal(res.is_danger || res.is_protected, true, `Expected danger/protected for: ${text}`);
  }

  const routineTexts = [
    'Big pothole on the main road in Loha',
    'Streetlight not working near Kinwat bus stand',
    'ration dukandar kam dhanya deto, Degloor',
    'रस्त्यावर खड्डे पडले आहेत',
    'Please follow up on my certificate',
  ];

  for (const text of routineTexts) {
    const res = evaluateHazardTripwire(text);
    assert.equal(res.triggered, false, `Expected NO hazard trigger for: ${text}`);
  }
});

test('resolveProductionDbConfig configures Supabase transaction pooler, session pooler, direct DB, and Cloud SQL Unix socket safely without leaking credentials', () => {
  const secret = 'SuperSecretPass!987';

  // 1. Supabase Transaction Pooler (:6543) — omits startup statement_timeout, enables SSL + keepAlive
  const supaTx = resolveProductionDbConfig({
    DATABASE_URL: `postgresql://postgres.demo:${encodeURIComponent(secret)}@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true`,
    NYAYAFLOW_ACTIVE_WORKERS: '2',
  });
  assert.equal(supaTx.error, null);
  assert.equal(supaTx.hasSharedDb, true);
  assert.equal(supaTx.provider, 'supabase-pooler-tx');
  assert.equal(supaTx.pgbouncerTxMode, true);
  assert.equal(supaTx.sslMode, 'unverified-tls');
  assert.equal(supaTx.poolMax, 6);
  assert.equal('statement_timeout' in (supaTx.poolConfig ?? {}), false);
  assert.equal(supaTx.poolConfig?.query_timeout, 12_000);
  assert.equal(supaTx.poolConfig?.keepAlive, true);
  assert.equal(formatDbConfigSummary(supaTx).includes(secret), false);

  // 2. Supabase Session Pooler (:5432) — keeps startup statement_timeout
  const supaSession = resolveProductionDbConfig({
    SUPABASE_DB_URL: `postgresql://postgres.demo:${encodeURIComponent(secret)}@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`,
  });
  assert.equal(supaSession.provider, 'supabase-pooler-session');
  assert.equal(supaSession.pgbouncerTxMode, false);
  assert.equal(supaSession.poolConfig?.statement_timeout, 12_000);

  // 3. Direct Supabase DB with strict verified TLS
  const supaDirect = resolveProductionDbConfig({
    DATABASE_URL: `postgresql://postgres:${encodeURIComponent(secret)}@db.demo.supabase.co:5432/postgres?sslmode=verify-full`,
  });
  assert.equal(supaDirect.provider, 'supabase-direct');
  assert.equal(supaDirect.sslMode, 'verified');
  assert.deepEqual(supaDirect.poolConfig?.ssl, { rejectUnauthorized: true });

  // 4. Google Cloud SQL Unix socket — MUST disable SSL and set socket host path cleanly
  const cloudSql = resolveProductionDbConfig({
    DATABASE_URL: `postgresql://nyayaflow:${encodeURIComponent(secret)}@/nyayaflow?host=/cloudsql/my-proj:asia-south1:nyaya-pg`,
  });
  assert.equal(cloudSql.error, null);
  assert.equal(cloudSql.provider, 'cloudsql-socket');
  assert.equal(cloudSql.sslMode, 'disabled');
  assert.equal(cloudSql.poolConfig?.ssl, false);
  assert.equal(cloudSql.poolConfig?.host, '/cloudsql/my-proj:asia-south1:nyaya-pg');
  assert.equal(cloudSql.poolConfig?.database, 'nyayaflow');
  assert.equal(cloudSql.poolConfig?.password, secret);
  assert.equal(formatDbConfigSummary(cloudSql).includes(secret), false);

  // 5. Priority order: PGBOUNCER_URL wins over DATABASE_URL
  const priority = resolveProductionDbConfig({
    PGBOUNCER_URL: `postgresql://u:${encodeURIComponent(secret)}@pgbouncer.internal:6432/nyayaflow?pgbouncer=true`,
    DATABASE_URL: 'postgresql://u:p@localhost:5432/nyayaflow',
  });
  assert.equal(priority.sourceEnvKey, 'PGBOUNCER_URL');
  assert.equal(priority.pgbouncerTxMode, true);

  // 6. Malformed URL returns structured error and never leaks secret
  const bad = resolveProductionDbConfig({
    DATABASE_URL: `mysql://user:${secret}@badhost/db`,
  });
  assert.ok(bad.error);
  assert.equal(bad.hasPgPool, false);
  assert.equal(formatDbConfigSummary(bad).includes(secret), false);
});
