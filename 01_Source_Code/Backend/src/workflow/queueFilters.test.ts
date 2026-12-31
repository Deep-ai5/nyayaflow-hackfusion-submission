import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import type { GrievancePage } from '../../../Frontend/src/api/client.ts';
import type { Grievance, NyayaRole } from '../../../Other_Files/shared/types.ts';

test('queue filters respect case visibility, pagination and private cache boundaries', async t => {
  const env = process.env;
  process.env = {
    NODE_ENV: 'test', NYAYAFLOW_PERSISTENCE: 'memory', NYAYAFLOW_AUTH_REQUIRED: 'true',
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  };
  t.after(() => { process.env = env; });
  const { globalStore: store } = await import('../db/store.ts');
  const { seedGrievancesFromDataset } = await import('../db/datasetSeeder.ts');
  const { createApiRouter } = await import('../routes.ts');
  const { signLocalJwt } = await import('../security/auth.ts');
  await seedGrievancesFromDataset(store);
  const base = [...store.grievances.values()].find(g => !g.sensitive && !g.identity_hiding && !g.is_danger_case)!;
  function add(id: string, changes: Partial<Grievance>) {
    store.upsertGrievance({
      ...base, id: `QUEUE-${id}`, trace_id: `TRACE-${id}`, citizen_session_id: 'owner',
      status: 'IN_PROGRESS', taluka: 'Nanded', category_id: 'CAT-A', department_id: 'DEPT-A',
      priority_band: 'P2', incident_id: null, ...changes,
    });
  }
  add('1', { incident_id: 'VISIBLE', followup_count: 1 });
  add('2', { department_id: 'DEPT-B', status: 'RESOLVED' });
  add('3', { category_id: 'CAT-B', status: 'REOPENED_DISPUTE' });
  add('4', { sensitive: true, incident_id: 'HIDDEN', status: 'PENDING_HUMAN_REVIEW', locality: 'HiddenStreet' });
  add('5', { status: 'DRAFT' });
  add('6', { citizen_session_id: 'other', taluka: 'Biloli', incident_id: 'OTHER' });

  const token = (role: NyayaRole, id: string, taluka: string | null = null) => signLocalJwt({
    user_id: id, role, taluka_id: taluka, auth_provider: 'local', full_name: 'Queue Test',
    email: `${id}@example.invalid`, created_at: new Date().toISOString(),
  });
  const owner = token('CITIZEN', 'owner');
  const app = express();
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = `http://127.0.0.1:${addr.port}/api/v1/grievances`;
  async function get(query: string, bearer = owner, status = 200, etag?: string) {
    const res = await fetch(`${url}?${query}`, {
      headers: { authorization: `Bearer ${bearer}`, ...(etag && { 'if-none-match': etag }) },
    });
    assert.equal(res.status, status, query);
    return res;
  }
  const page = async (query: string): Promise<GrievancePage> => (await get(query)).json();
  const ids = (p: GrievancePage) => p.items.map(g => g.id);

  await t.test('buckets intersect with existing filters before pagination and preserve scope', async () => {
    const all = await page('bucket=ALL&category_id=ALL&department_id=ALL');
    assert.equal(all.total, 5);
    assert.deepEqual(ids(await page('bucket=active')), ['QUEUE-1']);
    assert.deepEqual(ids(await page('bucket=resolved')), ['QUEUE-2']);
    const review = await page('bucket=Review&limit=1&offset=1');
    assert.equal(review.total, 2);
    assert.deepEqual(ids(review), ['QUEUE-3']);
    assert.deepEqual(review.scope, all.scope);
    assert.equal(review.followup_requested, 1);
    assert.deepEqual(ids(await page('bucket=review&category_id=CAT-A&department_id=DEPT-A')), ['QUEUE-4']);
    assert.equal((await page('bucket=review&status=RESOLVED')).total, 0);
    assert.deepEqual(ids(await page('bucket=active&priority=P2&followup=true&taluka=Nanded&q=queue-1')), ['QUEUE-1']);
    assert.equal((await page('bucket=review&q=HiddenStreet')).total, 0);
    assert.equal((await page('bucket=clustered&sensitive=true')).total, 0);
  });

  await t.test('cached results vary by each filter, citizen and officer jurisdiction', async () => {
    const query = 'bucket=clustered&category_id=CAT-A&department_id=DEPT-A';
    const res = await get(query);
    const tag = res.headers.get('etag');
    assert.ok(tag);
    assert.deepEqual(ids(await res.json()), ['QUEUE-1']);
    await get(query, owner, 304, tag);
    for (const changed of [query.replace('CAT-A', 'CAT-B'), query.replace('DEPT-A', 'DEPT-B'), query.replace('clustered', 'resolved')]) {
      assert.equal((await (await get(changed, owner, 200, tag)).json()).total, 0);
    }
    for (const [bearer, expected] of [
      [token('ADMIN', 'admin'), ['QUEUE-6', 'QUEUE-1']],
      [token('CITIZEN', 'other'), ['QUEUE-6']],
      [token('JUNIOR_OFFICER', 'junior', 'Nanded'), ['QUEUE-1']],
      [token('JUNIOR_OFFICER', 'second', 'Biloli'), ['QUEUE-6']],
    ] as const) {
      const result = await (await get(query, bearer, 200, tag)).json();
      assert.deepEqual(ids(result), expected);
      assert.equal(result.total, expected.length);
    }
    await get(query, owner, 304, tag);
  });

  await t.test('rejects unknown buckets, repeated values and oversized filters', async () => {
    await get('bucket=invalid', owner, 400);
    for (const key of ['bucket', 'category_id', 'department_id']) {
      await get(`${key}=ALL&${key}=ALL`, owner, 400);
      await get(`${key}=${'x'.repeat(201)}`, owner, 400);
    }
  });
});
