import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import type { ForumPost, NyayaRole } from '../../Other_Files/shared/types.ts';

test('Community forum', async (t) => {
  const prevEnv = process.env;
  process.env = {
    ...prevEnv,
    NODE_ENV: 'test',
    NYAYAFLOW_PERSISTENCE: 'memory',
    NYAYAFLOW_AUTH_REQUIRED: 'true',
    NYAYAFLOW_AUTH_SECRET: 'forum-test-secret-key-32-chars-minimum',
    GEMINI_API_KEY: '',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  t.after(() => {
    process.env = prevEnv;
  });

  const { createApiRouter } = await import('./routes.ts');
  const { signLocalJwt } = await import('./security/auth.ts');
  const token = (userId: string, role: NyayaRole, name: string) =>
    signLocalJwt({
      user_id: userId,
      role,
      full_name: name,
      email: `${userId}@example.invalid`,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
    });
  const citizen = token('CIT-FORUM', 'CITIZEN', 'Meera Joshi');
  const officer = token('OFF-FORUM', 'OFFICER', 'Officer Patil');
  const reader = token('CIT-READER', 'CITIZEN', 'Raj Kumar');

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = `http://127.0.0.1:${addr.port}/api/v1/forum/posts`;

  async function call(bearer: string | null, path: string, expected: number, body?: unknown) {
    const res = await fetch(url + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'content-type': 'application/json',
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, expected, `${path}: ${text.slice(0, 240)}`);
    return JSON.parse(text);
  }

  const draft = {
    title: 'Crosswalk near the library',
    body: 'Please repaint the faded markings.',
    category: 'CIVIC_IDEA',
    taluka: 'Kinwat',
  };

  await t.test('requires sign-in for every forum route', async () => {
    await call(null, '', 401);
    await call(null, '', 401, draft);
    await call(null, '/missing/comments', 401, { body: 'Agreed' });
    await call(null, '/missing/upvote', 401, {});
  });

  await t.test('citizens and staff can publish and filter by text, category and taluka', async () => {
    const { post } = await call(citizen, '', 201, { ...draft, author_role: 'ADMIN' });
    assert.equal(post.author_role, 'CITIZEN');
    assert.equal(post.author_name, 'Meera Joshi');
    assert.equal(post.upvotes, 1);
    assert.deepEqual(post.upvoted_by, ['CIT-FORUM']);
    const { post: notice } = await call(officer, '', 201, {
      title: 'Road works',
      body: 'Crosswalk repairs start tomorrow.',
      category: 'ALERT',
      taluka: 'Nanded',
    });
    assert.equal(notice.author_role, 'OFFICER');
    assert.equal(notice.author_name, 'Officer Patil');

    for (const [query, ids] of [
      ['q=CROSSWALK', [post.id, notice.id]],
      ['q=crosswalk&category=ALERT', [notice.id]],
      ['q=crosswalk&taluka=kinwat', [post.id]],
      ['q=crosswalk&taluka=Kinwat&category=ALERT', []],
      ['q=unmatchedforumquery', []],
    ] as const) {
      const { items, total } = await call(reader, `?${query}`, 200);
      assert.equal(total, ids.length, query);
      assert.deepEqual(items.map((item: ForumPost) => item.id).sort(), [...ids].sort(), query);
    }
    const first = await call(reader, '?q=crosswalk&limit=1', 200);
    const second = await call(reader, '?q=crosswalk&limit=1&offset=1', 200);
    assert.equal(first.total, 2);
    assert.ok(first.has_more && !second.has_more);
    assert.notEqual(first.items[0].id, second.items[0].id);
  });

  await t.test('comments and vote toggles preserve totals and hide IDs of other users', async () => {
    const { post } = await call(citizen, '', 201, { ...draft, title: 'Footbridge lighting' });
    const comments = `/${post.id}/comments`;
    const vote = `/${post.id}/upvote`;
    const reply = await call(officer, comments, 201, { body: '  Inspection scheduled.  ' });
    assert.equal(reply.comment.body, 'Inspection scheduled.');
    assert.equal(reply.comment.post_id, post.id);
    assert.equal(reply.comment.author_role, 'OFFICER');
    assert.deepEqual(reply.post.comments, [reply.comment]);
    assert.ok(!Object.hasOwn(reply.post, 'author_user_id'));
    assert.deepEqual(reply.post.upvoted_by, []);

    const { post: voted } = await call(officer, vote, 200, {});
    assert.equal(voted.upvotes, 2);
    assert.deepEqual(voted.upvoted_by, ['OFF-FORUM']);
    assert.ok(!Object.hasOwn(voted, 'author_user_id'));

    const {
      items: [view],
    } = await call(reader, '?q=footbridge', 200);
    assert.equal(view.id, post.id);
    assert.equal(view.upvotes, 2);
    assert.deepEqual(view.upvoted_by, []);
    assert.ok(!Object.hasOwn(view, 'author_user_id'));
    assert.equal(view.comments[0].id, reply.comment.id);
    assert.ok(!Object.hasOwn(view.comments[0], 'author_user_id'));

    const followUp = await call(citizen, comments, 201, { body: 'Thank you!' });
    assert.deepEqual(followUp.post.upvoted_by, ['CIT-FORUM']);
    assert.ok(!Object.hasOwn(followUp.post.comments[0], 'author_user_id'));
    const { post: undone } = await call(officer, vote, 200, {});
    assert.equal(undone.upvotes, 1);
    assert.deepEqual(undone.upvoted_by, []);
    assert.ok(!Object.hasOwn(undone, 'author_user_id'));
    assert.ok(!Object.hasOwn(undone.comments[1], 'author_user_id'));
    const {
      items: [own],
    } = await call(citizen, '?q=footbridge', 200);
    assert.equal(own.upvotes, 1);
    assert.deepEqual(own.upvoted_by, ['CIT-FORUM']);
  });

  await t.test('rejects invalid lengths and unknown post IDs', async () => {
    for (const invalid of [
      { title: ' abc ' },
      { title: 'x'.repeat(141) },
      { body: 'short' },
      { body: 'x'.repeat(2001) },
    ]) {
      await call(citizen, '', 400, { ...draft, ...invalid });
    }
    const { post } = await call(citizen, '', 201, draft);
    for (const body of [' x ', 'x'.repeat(601)]) {
      await call(officer, `/${post.id}/comments`, 400, { body });
    }
    await call(citizen, '/missing/comments', 404, { body: 'Agreed' });
    await call(citizen, '/missing/upvote', 404, {});
  });
});
