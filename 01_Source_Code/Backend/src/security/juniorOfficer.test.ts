import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { createApiRouter } from '../routes.ts';
import { isAuthorizedForTaluka, isStaffRole, signLocalJwt } from './auth.ts';
import { userService } from './userService.ts';

test('Junior Officer role hierarchy, taluka scoping, and supervisor provisioning rules', async (t) => {
  const prevAuth = process.env.NYAYAFLOW_AUTH_REQUIRED;
  const prevSecret = process.env.NYAYAFLOW_AUTH_SECRET;
  process.env.NYAYAFLOW_AUTH_REQUIRED = 'true';
  process.env.NYAYAFLOW_AUTH_SECRET = 'junior-officer-hierarchy-test-secret-32chars';
  userService.resetForTests();

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  t.after(() => {
    server.close();
    userService.resetForTests();
    if (prevAuth === undefined) delete process.env.NYAYAFLOW_AUTH_REQUIRED;
    else process.env.NYAYAFLOW_AUTH_REQUIRED = prevAuth;
    if (prevSecret === undefined) delete process.env.NYAYAFLOW_AUTH_SECRET;
    else process.env.NYAYAFLOW_AUTH_SECRET = prevSecret;
  });

  // 1. Unit checks for isStaffRole and isAuthorizedForTaluka
  assert.equal(isStaffRole('JUNIOR_OFFICER'), true);
  assert.equal(
    isAuthorizedForTaluka({ userId: 'JR-1', role: 'JUNIOR_OFFICER', talukaId: 'Kinwat' }, 'Kinwat'),
    true
  );
  assert.equal(
    isAuthorizedForTaluka({ userId: 'JR-1', role: 'JUNIOR_OFFICER', talukaId: 'Kinwat' }, 'Nanded'),
    false
  );
  // Fail-closed if JUNIOR_OFFICER has no talukaId
  assert.equal(
    isAuthorizedForTaluka({ userId: 'JR-BAD', role: 'JUNIOR_OFFICER' }, 'Nanded'),
    false
  );
  // Higher officers see everything
  assert.equal(isAuthorizedForTaluka({ userId: 'SUP-1', role: 'SUPERVISOR' }, 'Kinwat'), true);
  assert.equal(isAuthorizedForTaluka({ userId: 'ADM-1', role: 'ADMIN' }, 'Degloor'), true);

  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  const nowIso = new Date().toISOString();
  const adminToken = signLocalJwt({
    user_id: 'ADM-TEST',
    role: 'ADMIN',
    email: 'admin@nanded.gov.in',
    full_name: 'Admin Godview',
    auth_provider: 'local',
    created_at: nowIso,
  });
  const supervisorToken = signLocalJwt({
    user_id: 'SUP-TEST',
    role: 'SUPERVISOR',
    email: 'sup@nanded.gov.in',
    full_name: 'District Supervisor',
    auth_provider: 'local',
    created_at: nowIso,
  });

  const call = async (path: string, method: 'GET' | 'POST' | 'PATCH', bearer: string, body?: unknown, expected = 200) => {
    const res = await fetch(`${baseUrl}/${path}`, {
      method,
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const txt = await res.text();
    assert.equal(res.status, expected, txt.slice(0, 240));
    return txt.startsWith('{') ? JSON.parse(txt) : txt;
  };

  // 2. JUNIOR_OFFICER without taluka_id is rejected (400)
  await call(
    'auth/users',
    'POST',
    supervisorToken,
    { email: 'jr1@nanded.gov.in', full_name: 'Jr Missing Taluka', password: 'password123', role: 'JUNIOR_OFFICER' },
    400
  );

  // 3. SUPERVISOR can provision JUNIOR_OFFICER with taluka_id
  const jrRes = await call(
    'auth/users',
    'POST',
    supervisorToken,
    { email: 'jr.kinwat@nanded.gov.in', full_name: 'Kinwat Jr Officer', password: 'password123', role: 'JUNIOR_OFFICER', taluka_id: 'Kinwat' },
    201
  );
  assert.equal(jrRes.user.role, 'JUNIOR_OFFICER');
  assert.equal(jrRes.user.taluka_id, 'Kinwat');
  assert.ok(jrRes.user.user_id.startsWith('JR-'));

  // 4. SUPERVISOR cannot provision ADMIN or SUPERVISOR (403)
  await call(
    'auth/users',
    'POST',
    supervisorToken,
    { email: 'escalate@nanded.gov.in', full_name: 'Fake Admin', password: 'password123', role: 'ADMIN' },
    403
  );

  // 5. JUNIOR_OFFICER cannot view /auth/users or /admin/stats (403)
  const jrToken = signLocalJwt(jrRes.user);
  await call('auth/users', 'GET', jrToken, undefined, 403);
  await call('admin/stats', 'GET', jrToken, undefined, 403);

  // 6. ADMIN can promote/reassign JUNIOR_OFFICER via PATCH /auth/users/:id
  const updated = await call(
    `auth/users/${jrRes.user.user_id}`,
    'PATCH',
    adminToken,
    { role: 'OFFICER', taluka_id: 'Nanded' },
    200
  );
  assert.equal(updated.user.role, 'OFFICER');
  assert.equal(updated.user.taluka_id, 'Nanded');
});
