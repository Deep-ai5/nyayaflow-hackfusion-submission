import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import {
  getJwtSigningSecret,
  isAuthorizedForTaluka,
  protectRouteByConvention,
  signLocalJwt,
  verifyBearer,
} from './auth.ts';
import { createRateLimiter, securityHeaders } from './hardening.ts';
import { hashPassword, userService, verifyPassword } from './userService.ts';
import { createApiRouter } from '../routes.ts';

function signJwt(payload: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

function makeMockRes() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let jsonBody: unknown;
  const res = {
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return this;
    },
  } as unknown as Response;
  return {
    res,
    headers,
    get statusCode() {
      return statusCode;
    },
    get jsonBody() {
      return jsonBody;
    },
  };
}

function runRouteGuard(opts: {
  method: string;
  path: string;
  authHeader?: string;
  body?: Record<string, unknown>;
}) {
  let nextCalled = false;
  const req = {
    method: opts.method,
    path: opts.path,
    body: opts.body,
    header(name: string) {
      return name.toLowerCase() === 'authorization' ? opts.authHeader : undefined;
    },
  } as unknown as Request;
  const mock = makeMockRes();
  protectRouteByConvention(req, mock.res, () => {
    nextCalled = true;
  });
  return { nextCalled, statusCode: mock.statusCode, jsonBody: mock.jsonBody };
}

test('verifyBearer trusts Supabase app_metadata.role and ignores authenticated top-level role', () => {
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  process.env.SUPABASE_JWT_SECRET = 'test-secret-key-for-nyayaflow';
  try {
    const token = signJwt(
      {
        sub: 'user-officer-1',
        role: 'authenticated',
        app_metadata: { role: 'officer' },
        email: 'officer@example.gov',
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      process.env.SUPABASE_JWT_SECRET
    );
    const principal = verifyBearer(`Bearer ${token}`);
    assert.deepEqual(principal, {
      userId: 'user-officer-1',
      role: 'OFFICER',
      email: 'officer@example.gov',
    });
  } finally {
    process.env.SUPABASE_JWT_SECRET = prevSecret;
  }
});

test('verifyBearer ignores user-editable user_metadata.role to prevent privilege escalation', () => {
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  process.env.SUPABASE_JWT_SECRET = 'test-secret-key-for-nyayaflow';
  try {
    const token = signJwt(
      {
        sub: 'user-citizen-1',
        role: 'authenticated',
        user_metadata: { role: 'ADMIN' },
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      process.env.SUPABASE_JWT_SECRET
    );
    const principal = verifyBearer(`Bearer ${token}`);
    assert.equal(principal?.role, 'CITIZEN');
  } finally {
    process.env.SUPABASE_JWT_SECRET = prevSecret;
  }
});

test('verifyBearer rejects expired and not-yet-valid tokens', () => {
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  process.env.SUPABASE_JWT_SECRET = 'test-secret-key-for-nyayaflow';
  try {
    const now = Math.floor(Date.now() / 1000);
    const expired = signJwt({ sub: 'u1', exp: now - 10 }, process.env.SUPABASE_JWT_SECRET);
    const notYetValid = signJwt({ sub: 'u1', nbf: now + 60, exp: now + 300 }, process.env.SUPABASE_JWT_SECRET);
    assert.equal(verifyBearer(`Bearer ${expired}`), null);
    assert.equal(verifyBearer(`Bearer ${notYetValid}`), null);
  } finally {
    process.env.SUPABASE_JWT_SECRET = prevSecret;
  }
});

test('protectRouteByConvention requires authentication by default and enforces strict RBAC', () => {
  const prevAuth = process.env.NYAYAFLOW_AUTH_REQUIRED;
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  delete process.env.NYAYAFLOW_AUTH_REQUIRED;
  process.env.SUPABASE_JWT_SECRET = 'test-secret-key-for-nyayaflow';
  try {
    const secret = getJwtSigningSecret();
    const now = Math.floor(Date.now() / 1000);
    const citizenAuth = `Bearer ${signJwt(
      { sub: 'cit-1', role: 'authenticated', exp: now + 300 },
      secret
    )}`;
    const officerAuth = `Bearer ${signJwt(
      { sub: 'off-1', role: 'authenticated', app_metadata: { role: 'OFFICER' }, exp: now + 300 },
      secret
    )}`;
    const adminAuth = `Bearer ${signJwt(
      { sub: 'adm-1', role: 'authenticated', app_metadata: { role: 'ADMIN' }, exp: now + 300 },
      secret
    )}`;

    // Public routes remain accessible without login
    assert.equal(runRouteGuard({ method: 'GET', path: '/categories' }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'GET', path: '/traces' }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'GET', path: '/auth/config' }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'POST', path: '/auth/login' }).nextCalled, true);

    // Unauthenticated access to citizen intake, grievances, and officer endpoints returns 401
    assert.equal(runRouteGuard({ method: 'POST', path: '/intake/draft' }).statusCode, 401);
    assert.equal(runRouteGuard({ method: 'POST', path: '/intake/audio' }).statusCode, 401);
    assert.equal(runRouteGuard({ method: 'GET', path: '/grievances' }).statusCode, 401);
    assert.equal(runRouteGuard({ method: 'GET', path: '/officer/queue' }).statusCode, 401);
    assert.equal(runRouteGuard({ method: 'GET', path: '/incidents' }).statusCode, 401);

    // Citizen can run intake but is blocked from privileged officer & admin routes
    assert.equal(runRouteGuard({ method: 'POST', path: '/intake/draft', authHeader: citizenAuth }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'GET', path: '/incidents', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'GET', path: '/officer/queue', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'PATCH', path: '/categories/C001', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'PATCH', path: '/grievances/GRV-1/assign', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'PATCH', path: '/grievances/GRV-1/status', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'GET', path: '/audit-logs', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'GET', path: '/outbox', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'POST', path: '/safety-proof/run-all', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'POST', path: '/demo/scenario/s1', authHeader: citizenAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'POST', path: '/auth/users', authHeader: citizenAuth }).statusCode, 403);

    // Officer allowed on operational routes but blocked on admin /dev routes
    assert.equal(runRouteGuard({ method: 'PATCH', path: '/grievances/GRV-1/assign', authHeader: officerAuth }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'GET', path: '/audit-logs', authHeader: officerAuth }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'GET', path: '/incidents', authHeader: officerAuth }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'PATCH', path: '/categories/C001', authHeader: officerAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'POST', path: '/safety-proof/run-all', authHeader: officerAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'POST', path: '/demo/scenario/s1', authHeader: officerAuth }).statusCode, 403);
    assert.equal(runRouteGuard({ method: 'POST', path: '/auth/users', authHeader: officerAuth }).statusCode, 403);

    // Admin allowed on admin /dev routes
    assert.equal(runRouteGuard({ method: 'PATCH', path: '/categories/C001', authHeader: adminAuth }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'POST', path: '/safety-proof/run-all', authHeader: adminAuth }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'POST', path: '/demo/scenario/s1', authHeader: adminAuth }).nextCalled, true);
    assert.equal(runRouteGuard({ method: 'POST', path: '/auth/users', authHeader: adminAuth }).nextCalled, true);
  } finally {
    process.env.NYAYAFLOW_AUTH_REQUIRED = prevAuth;
    process.env.SUPABASE_JWT_SECRET = prevSecret;
  }
});

test('scrypt password hashing & end-to-end auth + citizen ownership isolation work cleanly', async () => {
  const hash = hashPassword('NandedDistrict#2026');
  assert.ok(hash.startsWith('scrypt:'));
  assert.equal(verifyPassword('NandedDistrict#2026', hash), true);
  assert.equal(verifyPassword('WrongPass#2026', hash), false);

  userService.resetForTests();
  const prevPasscode = process.env.NYAYAFLOW_ADMIN_PASSCODE;
  const prevAuth = process.env.NYAYAFLOW_AUTH_REQUIRED;
  delete process.env.NYAYAFLOW_ADMIN_PASSCODE;
  delete process.env.NYAYAFLOW_AUTH_REQUIRED;

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/v1', createApiRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

    // 1. First-run setup required before ADMIN exists
    const cfg1 = (await (await fetch(`${baseUrl}/auth/config`)).json()) as {
      first_run_setup_required: boolean;
      auth_enforced: boolean;
    };
    assert.equal(cfg1.auth_enforced, true);
    assert.equal(cfg1.first_run_setup_required, true);

    // 2. Claim first-run admin -> second claim must lock with 409
    const setupRes = await fetch(`${baseUrl}/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'devadmin@nanded.gov.in',
        full_name: 'Dev Admin',
        password: 'DevPassword!123',
      }),
    });
    assert.equal(setupRes.status, 201);
    const setupJson = (await setupRes.json()) as { token: string; user: { role: string } };
    assert.equal(setupJson.user.role, 'ADMIN');

    const secondSetupRes = await fetch(`${baseUrl}/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'attacker@example.com',
        full_name: 'Attacker',
        password: 'Password!123',
      }),
    });
    assert.equal(secondSetupRes.status, 409);

    // 3. Citizen self-registration ignores client-supplied role=ADMIN & forces CITIZEN
    const regARes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'citA@example.com',
        full_name: 'Citizen Alpha',
        password: 'CitizenPass!123',
        role: 'ADMIN',
      }),
    });
    assert.equal(regARes.status, 201);
    const citA = (await regARes.json()) as { token: string; user: { user_id: string; role: string } };
    assert.equal(citA.user.role, 'CITIZEN');

    const regBRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'citB@example.com',
        full_name: 'Citizen Beta',
        password: 'CitizenPass!123',
      }),
    });
    assert.equal(regBRes.status, 201);
    const citB = (await regBRes.json()) as { token: string; user: { user_id: string; role: string } };

    // 4. Citizen A submits a grievance -> Citizen B cannot view or dispute Citizen A's ticket (403)
    const createRes = await fetch(`${baseUrl}/grievances`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${citA.token}`,
      },
      body: JSON.stringify({
        citizen_session_id: 'SPOOFED-ID',
        citizen_confirmed:true,
        citizen_name: 'Citizen Alpha',
        citizen_contact: '9822011223',
        original_text: 'वजीराबाद मध्ये पथदिवे बंद आहेत.',
        normalized_english_query: 'Streetlights outage in Vazirabad Nanded',
        ai_summary: 'Streetlight outage in Vazirabad Nanded.',
        language: 'mr',
        category_id: 'C009',
        taluka: 'Nanded',
        locality: 'Vazirabad',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdTicket = (await createRes.json()) as { id: string; citizen_session_id: string };
    assert.equal(createdTicket.citizen_session_id, citA.user.user_id);

    const citBList = (await (
      await fetch(`${baseUrl}/grievances`, {
        headers: { Authorization: `Bearer ${citB.token}` },
      })
    ).json()) as { items: { id: string }[] };
    assert.equal(citBList.items.some((g) => g.id === createdTicket.id), false);

    const citBReadRes = await fetch(`${baseUrl}/grievances/${createdTicket.id}`, {
      headers: { Authorization: `Bearer ${citB.token}` },
    });
    assert.equal(citBReadRes.status, 403);

    // 5. Admin provisions a Mudkhed Officer; Officer signs in & succeeds
    const staffCreateRes = await fetch(`${baseUrl}/auth/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${setupJson.token}`,
      },
      body: JSON.stringify({
        email: 'officer.mudkhed@nanded.gov.in',
        full_name: 'Mudkhed Officer',
        password: 'OfficerPass!123',
        role: 'OFFICER',
        taluka_id: 'Mudkhed',
      }),
    });
    assert.equal(staffCreateRes.status, 201);

    const officerLoginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'officer.mudkhed@nanded.gov.in',
        password: 'OfficerPass!123',
      }),
    });
    assert.equal(officerLoginRes.status, 200);
    const officerLogin = (await officerLoginRes.json()) as { token: string; user: { role: string } };
    assert.equal(officerLogin.user.role, 'OFFICER');

    // Public traces remain reachable without Authorization header
    const publicTraceRes = await fetch(`${baseUrl}/traces`);
    assert.equal(publicTraceRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    userService.resetForTests();
    process.env.NYAYAFLOW_ADMIN_PASSCODE = prevPasscode;
    process.env.NYAYAFLOW_AUTH_REQUIRED = prevAuth;
  }
});

test('securityHeaders and createRateLimiter protect API responses without X-Frame-Options', () => {
  const headerMock = makeMockRes();
  let headerNext = false;
  securityHeaders({} as Request, headerMock.res, () => {
    headerNext = true;
  });
  assert.equal(headerNext, true);
  assert.equal(headerMock.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headerMock.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(headerMock.headers.get('x-frame-options'), undefined);

  const limiter = createRateLimiter({ windowMs: 10_000, max: 2, keyPrefix: 'test' });
  const req = { ip: '127.0.0.1', path: '/intake/draft', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;

  const r1 = makeMockRes();
  let n1 = false;
  limiter(req, r1.res, () => { n1 = true; });
  assert.equal(n1, true);

  const r2 = makeMockRes();
  let n2 = false;
  limiter(req, r2.res, () => { n2 = true; });
  assert.equal(n2, true);

  const r3 = makeMockRes();
  let n3 = false;
  limiter(req, r3.res, () => { n3 = true; });
  assert.equal(n3, false);
  assert.equal(r3.statusCode, 429);
  assert.ok(r3.headers.get('retry-after'));
});

test('verifyBearer extracts app_metadata.taluka_id and enforces taluka scoping per officer role', () => {
  const prevAuth = process.env.NYAYAFLOW_AUTH_REQUIRED;
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  process.env.NYAYAFLOW_AUTH_REQUIRED = 'true';
  process.env.SUPABASE_JWT_SECRET = 'test-secret-key-for-nyayaflow';
  try {
    const now = Math.floor(Date.now() / 1000);
    const kinwatOfficer = verifyBearer(
      `Bearer ${signLocalJwt({
        user_id: 'off-kinwat',
        email: 'kinwat@nanded.gov.in',
        full_name: 'Kinwat Officer',
        role: 'OFFICER',
        taluka_id: 'Kinwat',
        auth_provider: 'local',
        created_at: new Date(now * 1000).toISOString(),
      })}`
    );
    assert.equal(kinwatOfficer?.talukaId, 'Kinwat');
    assert.equal(isAuthorizedForTaluka(kinwatOfficer!, 'Kinwat'), true);
    assert.equal(isAuthorizedForTaluka(kinwatOfficer!, 'Mudkhed'), false);

    const districtAdmin = verifyBearer(
      `Bearer ${signLocalJwt({
        user_id: 'adm-district',
        email: 'admin@nanded.gov.in',
        full_name: 'District Admin',
        role: 'ADMIN',
        taluka_id: 'Nanded',
        auth_provider: 'local',
        created_at: new Date(now * 1000).toISOString(),
      })}`
    );
    assert.equal(isAuthorizedForTaluka(districtAdmin!, 'Kinwat'), true);
    assert.equal(isAuthorizedForTaluka(districtAdmin!, 'Mudkhed'), true);
  } finally {
    process.env.NYAYAFLOW_AUTH_REQUIRED = prevAuth;
    process.env.SUPABASE_JWT_SECRET = prevSecret;
  }
});
