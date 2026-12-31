import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import type { GrievancePage } from '../../../Frontend/src/api/client.ts';
import type { Grievance, NyayaRole } from '../../../Other_Files/shared/types.ts';

test('GET /grievances with the local V1 demo queue', async (t) => {
  // Initialize the server singletons without inherited database or service credentials.
  const env = process.env;
  process.env = {
    NODE_ENV: 'test',
    NYAYAFLOW_PERSISTENCE: 'memory',
    NYAYAFLOW_AUTH_REQUIRED: 'true',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  t.after(() => { process.env = env; });
  const { globalStore: store } = await import('../db/store.ts');
  const { seedGrievancesFromDataset } = await import('../db/datasetSeeder.ts');
  const { createApiRouter } = await import('../routes.ts');
  const { signLocalJwt } = await import('../security/auth.ts');
  assert.equal((await seedGrievancesFromDataset(store)).seeded_count, 800);

  // Give one citizen a protected P1, a resolved P2 and a disputed P3 across two talukas.
  const protectedId = 'GRV-00226', resolvedId = 'GRV-00302', lastId = 'GRV-00138';
  function update(id: string, changes: Partial<Grievance>) {
    const g = store.grievances.get(id)!;
    store.upsertGrievance({ ...g, ...changes, case_version: g.case_version + 1 });
  }
  update(protectedId, {
    citizen_session_id: 'reporter', original_text: 'HiddenNarrative', ai_summary: 'HiddenSummary',
    normalized_english_query: 'HiddenTranslation', locality: 'HiddenStreet', landmark: 'HiddenTower',
  });
  update(resolvedId, { citizen_session_id: 'reporter' });
  update(lastId, { citizen_session_id: 'reporter', status: 'REOPENED_DISPUTE', locality: 'Café Square' });

  const token = (role: NyayaRole, id: string, taluka: string | null = null) => signLocalJwt({
    user_id: id, role, full_name: 'Queue Test', email: `${id}@example.invalid`,
    auth_provider: 'local', taluka_id: taluka, created_at: new Date().toISOString(),
  });
  const admin = token('ADMIN', 'admin');
  const officer = token('OFFICER', 'officer', 'Nanded');
  const citizen = token('CITIZEN', 'reporter');
  const other = token('CITIZEN', 'other');
  const app = express();
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = `http://127.0.0.1:${addr.port}/api/v1/grievances`;
  async function get(path: string, bearer: string, status = 200, etag?: string) {
    const res = await fetch(url + path, {
      headers: {
        ...(bearer && { authorization: `Bearer ${bearer}` }),
        ...(etag && { 'if-none-match': etag }),
      },
    });
    assert.equal(res.status, status, `GET /grievances${path}`);
    return res;
  }
  const page = async (query: string, bearer = admin): Promise<GrievancePage> =>
    (await get(query, bearer)).json();
  const ids = (p: GrievancePage) => p.items.map(g => g.id);

  await t.test('protected fields cannot be inferred from search hits or counts', async () => {
    for (const bearer of [officer, citizen]) {
      const visible = await page(`?q=${protectedId}`, bearer);
      assert.deepEqual(ids(visible), [protectedId]);
      assert.equal(visible.items[0].locality, 'Withheld');
      const detail = await (await get(`/${protectedId}`, bearer)).json();
      assert.doesNotMatch(JSON.stringify([visible, detail]), /Hidden/);
      for (const term of ['HiddenNarrative', 'HiddenSummary', 'HiddenTranslation', 'HiddenStreet', 'HiddenTower']) {
        const result = await page(`?q=${term}`, bearer);
        assert.equal(result.total, 0, term);
        assert.deepEqual(result.items, []);
        assert.deepEqual(result.scope, visible.scope);
      }
    }
  });

  await t.test('scope counts precede filters and pagination but respect taluka and ownership', async () => {
    const open = [...store.grievances.values()].filter(g => g.taluka === 'Nanded' && g.status !== 'RESOLVED' && g.status !== 'DRAFT').length;
    const nanded = { total: 35, open, pending_review: 3, urgent: 4, talukas: ['Nanded'] };
    const owned = { total: 3, open: 2, pending_review: 2, urgent: 1, talukas: ['Biloli', 'Nanded'] };
    const query = '?limit=1&status=PENDING_HUMAN_REVIEW&priority=P1&taluka=Nanded';
    const reviews = await page(query, officer);
    assert.deepEqual(reviews.scope, nanded);
    assert.equal(reviews.total, 3);
    assert.equal(reviews.has_more, true);
    assert.deepEqual(ids(reviews), [protectedId]);
    const mine = await page(query, citizen);
    assert.deepEqual(mine.scope, owned);
    assert.equal(mine.total, 1);
    assert.equal(mine.has_more, false);
    assert.deepEqual(ids(mine), [protectedId]);
    assert.deepEqual(ids(await page('', citizen)), [resolvedId, protectedId, lastId]);
    const outside = await page('?taluka=Biloli', officer);
    assert.deepEqual(outside.scope, nanded);
    assert.equal(outside.total, 0);
    const biloli = await page('?taluka=Biloli', token('OFFICER', 'second-officer', 'Biloli'));
    assert.deepEqual(biloli.scope.talukas, ['Biloli']);
    assert.ok(biloli.total > 0);
    assert.deepEqual((await page('', other)).scope, { total: 0, open: 0, pending_review: 0, urgent: 0, talukas: [] });
  });

  await t.test('turnaround chart and queue use the same staff scope, even after a district request', async () => {
    const chart = async (bearer: string) => {
      const res = await fetch(new URL('intelligence/bottlenecks', url), { headers: { authorization: `Bearer ${bearer}` } });
      assert.equal(res.status, 200);
      const { bottlenecks, hotspots } = await res.json();
      const total = bottlenecks.reduce((n: number, b: { active_open_cases: number }) => n + b.active_open_cases, 0);
      assert.equal(total, (await page('?limit=1', bearer)).scope.open);
      return hotspots.map((h: { taluka: string }) => h.taluka);
    };
    assert.equal((await chart(admin)).length, 16);
    assert.deepEqual(await chart(officer), ['Nanded']);
    assert.deepEqual(await chart(token('JUNIOR_OFFICER', 'junior', 'Biloli')), ['Biloli']);
    assert.equal((await chart(admin)).length, 16);
  });

  await t.test('all 16 pages follow descending submission date then ID, including ties across pages', async () => {
    const expected = [...store.caseHistory].sort((a, b) =>
      b.submission_date.localeCompare(a.submission_date) || b.grievance_id.localeCompare(a.grievance_id));
    for (let offset = 0; offset < 800; offset += 50) {
      const result = await page(`?offset=${offset}`);
      assert.equal(result.limit, 50);
      assert.equal(result.offset, offset);
      assert.equal(result.total, 800);
      assert.equal(result.has_more, offset < 750);
      assert.deepEqual(ids(result), expected.slice(offset, offset + 50).map(g => g.grievance_id));
    }
    const pastEnd = await page('?offset=800&limit=999');
    assert.equal(pastEnd.limit, 200);
    assert.equal(pastEnd.has_more, false);
    assert.deepEqual(pastEnd.items, []);
  });

  await t.test('search and direct detail reach the last page independently of the current page', async () => {
    const last = (await page('?offset=750')).items.at(-1)!;
    assert.equal(last.id, lastId);
    assert.ok(last.workflow?.events.length);
    assert.deepEqual(ids(await page(`?q=${lastId.toLowerCase()}`)), [lastId]);
    const query = `?q=${encodeURIComponent('  CAFE\u0301 SQUARE ')}&priority=P3&taluka=Biloli`;
    assert.deepEqual(ids(await page(query)), [lastId]);
    assert.equal((await page(`${query}&status=RESOLVED`)).total, 0);
    for (const bearer of [admin, citizen]) {
      const detail = await (await get(`/${lastId}`, bearer)).json();
      assert.deepEqual(detail.grievance, last);
    }
  });

  await t.test('list and detail require authentication and enforce case access', async () => {
    for (const path of ['', `/${lastId}`]) {
      for (const bearer of ['', 'invalid']) await (await get(path, bearer, 401)).json();
    }
    for (const bearer of [officer, other]) {
      assert.equal((await page(`?q=${lastId}`, bearer)).total, 0);
      await (await get(`/${lastId}`, bearer, 403)).json();
    }
    await (await get('/GRV-MISSING', admin, 404)).json();
  });

  await t.test('private ETags revalidate the same page and change with scope, query, page or content', async () => {
    const query = '?q=grv-00&limit=1';
    const initial = await get(query, citizen);
    const tag = initial.headers.get('etag');
    assert.ok(tag);
    assert.doesNotMatch(tag, /reporter|grv-00/i);
    assert.equal(initial.headers.get('cache-control'), 'private, no-cache');
    assert.deepEqual(ids(await initial.json()), [resolvedId]);
    const unchanged = await get(query, citizen, 304, tag);
    assert.equal(unchanged.headers.get('etag'), tag);
    assert.equal(await unchanged.text(), '');
    await (await get(query, '', 401, tag)).json();
    for (const [path, bearer, expected] of [
      [query, other, []],
      [`${query}&offset=1`, citizen, [protectedId]],
      [`?q=${lastId}&limit=1`, citizen, [lastId]],
    ] as const) {
      const changed = await get(path, bearer, 200, tag);
      assert.notEqual(changed.headers.get('etag'), tag);
      assert.deepEqual(ids(await changed.json()), expected);
    }
    // A store version change alone should not invalidate an identical response.
    update(lastId, { locality: 'Off-page Square' });
    assert.equal(await (await get(query, citizen, 304, tag)).text(), '');
    update(resolvedId, { locality: 'Updated Square' });
    const updated = await get(query, citizen, 200, tag);
    assert.notEqual(updated.headers.get('etag'), tag);
    assert.equal((await updated.json()).items[0].locality, 'Updated Square');
  });
});
