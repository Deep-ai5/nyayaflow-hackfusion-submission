import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hydrateRowsIntoState, NyayaFlowPersistence, type PersistedRow } from './persistence.ts';
import type { AuditLog, ForumPost, Grievance, OutboxMessage } from '../../../Other_Files/shared/types.ts';

test('SQLite reloads the latest forum thread alongside feedback and assistant conversations', async (t) => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-forum-'));
  const open = () => new NyayaFlowPersistence({ forceMode: 'sqlite', sqlitePath: path.join(dir, 'forum.sqlite'), env: {} });
  let db = open();
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const created_at = '2026-12-30T10:00:00.000Z';
  const updated_at = '2026-12-30T11:00:00.000Z';
  const author = { author_user_id: 'CIT-1', author_name: 'Citizen', author_role: 'CITIZEN' } as const;
  const post: ForumPost = {
    ...author, id: 'FRM-1', category: 'CIVIC_IDEA', taluka: 'Nanded',
    title: 'Drain clearing', body: 'Please clear the drains before the rains.',
    upvotes: 0, upvoted_by: [], comments: [], created_at, updated_at: created_at,
  };
  const thread: ForumPost = {
    ...post, upvotes: 1, upvoted_by: ['CIT-1'], updated_at,
    comments: [{ ...author, id: 'CMT-1', post_id: post.id, body: 'Update', created_at: updated_at }],
  };
  await db.runInTransactionAsync(() => {
    db.expectInsert(post.id);
    db.persistForumPost(post);
  });
  thread.case_version = 1;
  await db.runInTransactionAsync(() => {
    db.expectVersion(post); // Pre-versioning threads compare as version zero.
    db.persistForumPost(thread);
  });
  let published = false;
  await assert.rejects(db.runInTransactionAsync(() => {
    db.expectVersion(post);
    db.persistForumPost({ ...post, case_version: 1, updated_at });
    db.afterCommit(() => { published = true; });
  }), /Concurrent case update/);
  assert.equal(published, false);
  db.persistForumPost({ ...post, updated_at: '2027-01-01T00:00:00.000Z' });
  assert.deepEqual(await db.fetchRecordById(post.id), thread);
  db.writeSqliteBatch([
    { record_id: 'FB-1', record_type: 'citizen_feedback', payload: { feedback_id: 'FB-1' }, updated_at },
    { record_id: 'CONV-1', record_type: 'assistant_conversation', payload: { conversation_id: 'CONV-1' }, updated_at },
  ]);
  db.close();
  db = open();
  const state = await db.loadAll();
  assert.deepEqual(state.forumPosts, [thread]);
  assert.deepEqual(state.feedbacks.map(f => f.feedback_id), ['FB-1']);
  assert.deepEqual(state.assistantConversations.map(c => c.conversation_id), ['CONV-1']);
});

test('Background sync sends new and pending legacy forum rows using the original PostgreSQL schema', async (t) => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-forum-sync-'));
  const open = () => new NyayaFlowPersistence({
    forceMode: 'sqlite', sqlitePath: path.join(dir, 'forum.sqlite'),
    env: { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test' },
  });
  let db = open();
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const uploaded: PersistedRow[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    uploaded.push(...JSON.parse(String(init.body)));
    return new Response(null, { status: 201 });
  });
  const updated_at = '2026-12-30T10:00:00.000Z';
  const legacy = {
    id: 'FRM-OLD', title: 'Street lighting', body: 'Please check the lamps.', category: 'ALERT',
    taluka: 'Nanded', author_name: 'Citizen', author_role: 'CITIZEN', upvotes: 0,
    upvoted_by: [], comments: [], created_at: updated_at, updated_at,
  } satisfies ForumPost;
  db.writeSqliteBatch([{ record_id: legacy.id, record_type: 'forum_post', payload: legacy, updated_at }]);
  db.close();
  db = open();
  assert.deepEqual((await db.loadAll()).forumPosts, [legacy]);
  const post = { ...legacy, id: 'FRM-NEW', case_version: 2, key: 'snapshot', snapshot: { version: 99 } };
  db.persistForumPost(post);
  assert.throws(() => db.persistForumPost({ ...post, id: 'CFG:snapshot' }), /Invalid forum post ID/);
  assert.equal((await db.flushSupabaseSync()).synced, 2);
  assert.deepEqual(uploaded.map(row => row.record_type), ['runtime_config', 'runtime_config']);
  const state = hydrateRowsIntoState(uploaded);
  assert.deepEqual(state.forumPosts, [legacy, post]);
  assert.equal(state.snapshot, undefined);
});

test('SQLite persistence round-trips grievances, audit logs, outbox messages, and dense vectors across restarts', async () => {
  const tmpFile = path.join(process.cwd(), `nyayaflow-test-${Date.now()}.sqlite`);
  try {
    const db1 = new NyayaFlowPersistence({ forceMode: 'sqlite', sqlitePath: tmpFile });
    assert.equal(db1.mode, 'sqlite');
    assert.equal(db1.status, 'enabled');

    const sampleGrievance = {
      id: 'GRV-2026-9901',
      citizen_session_id: 'CIT-TEST-1',
      citizen_name_masked: 'V*** S***',
      citizen_contact_masked: '******4556',
      original_text: 'Streetlight broken in Vazirabad',
      normalized_english_query: 'Streetlight broken in Vazirabad Nanded',
      ai_summary: 'Streetlight broken in Vazirabad',
      language: 'en',
      category_id: 'C009',
      category_name: 'Street Lighting and Electricity',
      subcategory_name: 'Streetlight not working',
      department_id: 'D005',
      department_name: 'Electricity Distribution Department',
      taluka: 'Nanded',
      locality: 'Vazirabad',
      landmark: null,
      urgency: 'Medium',
      sentiment: 'Frustrated',
      confidence: 0.92,
      priority_score: 52,
      priority_band: 'P3',
      priority_breakdown: {
        severity_score: 40,
        urgency_score: 50,
        population_score: 30,
        total_score: 52,
        band: 'P3',
        distinct_citizens: 1,
        hazard_cues: [],
        floor_applied: false,
        reasons: ['Baseline'],
      },
      status: 'WORK_ORDER_DISPATCHED',
      policy_decision: 'ALLOW',
      policy_rule_id: 'RULE_AUTO_ALLOWED',
      sensitive: false,
      identity_hiding: false,
      ai_auto_closed: false,
      resolution_actor: 'AI_SYSTEM',
      resolution_notes: null,
      copilot_draft: null,
      incident_id: null,
      submitted_at: '2026-11-28T10:00:00.000Z',
      due_at: '2026-12-01T10:00:00.000Z',
      case_version: 1,
      trace_id: 'TRC-test9901',
      spans: [],
    } as Grievance;

    const sampleLog: AuditLog = {
      log_id: 'LOG-9901',
      timestamp: '2026-11-28T10:00:01.000Z',
      grievance_id: 'GRV-2026-9901',
      actor: 'AI_SYSTEM',
      agent_name: 'PolicyAgent',
      model: 'deterministic-control-plane',
      confidence: 0.92,
      operation: 'process_grievance',
      policy_decision: 'ALLOW',
      rule_id: 'RULE_AUTO_ALLOWED',
      policy_version: 1,
      reasoning_summary: 'Routine case approved.',
      reasoning: 'Routine case approved.',
      trace_id: 'TRC-test9901',
      span_json: {},
      result: 'WORK_ORDER_DISPATCHED',
    };

    const sampleMsg: OutboxMessage = {
      message_id: 'MSG-9901',
      idempotency_key: 'IDEMP-9901',
      grievance_id: 'GRV-2026-9901',
      channel: 'MOCK_WEBHOOK',
      recipient: 'MOCK-WEBHOOK-D005',
      payload: { ok: true },
      delivery_status: 'DELIVERED_TO_MOCK_OUTBOX',
      created_at: '2026-11-28T10:00:02.000Z',
    };

    db1.persistGrievance(sampleGrievance);
    db1.persistAuditLog(sampleLog);
    db1.persistOutboxMessage(sampleMsg);
    db1.persistEmbedding('grv:GRV-2026-9901', [0.5, 0.5, 0.5, 0.5]);

    const status = db1.getStatus();
    assert.equal(status.persisted_counts.grievances, 1);
    assert.equal(status.persisted_counts.audit_logs, 1);
    assert.equal(status.persisted_counts.outbox, 1);
    assert.equal(status.persisted_counts.embeddings, 1);
    db1.close();

    // Reopen fresh instance simulating server restart
    const db2 = new NyayaFlowPersistence({ forceMode: 'sqlite', sqlitePath: tmpFile });
    const hydrated = await db2.loadAll();
    assert.equal(hydrated.grievances.length, 1);
    assert.equal(hydrated.grievances[0].id, 'GRV-2026-9901');
    assert.equal(hydrated.auditLogs.length, 1);
    assert.equal(hydrated.outbox.length, 1);
    assert.equal(hydrated.embeddings.length, 1);
    assert.equal(hydrated.embeddings[0].key, 'grv:GRV-2026-9901');
    db2.close();
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpFile + suffix)) {
        fs.unlinkSync(tmpFile + suffix);
      }
    }
  }
});

test('SQLite path confinement rejects directory traversal outside workspace or /tmp', () => {
  const db = new NyayaFlowPersistence({
    forceMode: 'sqlite',
    sqlitePath: '../../../../etc/passwd',
  });
  assert.equal(db.mode, 'memory');
});
