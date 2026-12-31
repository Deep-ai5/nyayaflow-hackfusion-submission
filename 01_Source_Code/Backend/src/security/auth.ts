import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuthUser, NyayaRole } from '../../../Other_Files/shared/types.ts';

export type { NyayaRole };
export interface NyayaPrincipal {
  userId: string;
  role: NyayaRole;
  email?: string;
  fullName?: string;
  talukaId?: string;
}

declare global {
  namespace Express {
    interface Request {
      nyayaPrincipal?: NyayaPrincipal;
    }
  }
}

const roleRank: Record<NyayaRole, number> = {
  CITIZEN: 1,
  JUNIOR_OFFICER: 2,
  OFFICER: 3,
  SUPERVISOR: 4,
  ADMIN: 5,
};
const VALID_ROLES = new Set<NyayaRole>(['CITIZEN', 'JUNIOR_OFFICER', 'OFFICER', 'SUPERVISOR', 'ADMIN']);

// Process-scoped cryptographic fallback secret when external JWT secret env vars are unset.
const EPHEMERAL_JWT_SECRET = crypto.randomBytes(32).toString('hex');

const READ_ONLY_TOOLS = new Set([
  'get_category_rules',
  'search_historical_cases',
  'detect_duplicate_incidents',
  'compute_priority_and_sla',
  'evaluate_policy_gate',
]);

export function getJwtSigningSecret(): string {
  const configured =
    process.env.SUPABASE_JWT_SECRET?.trim() || process.env.NYAYAFLOW_AUTH_SECRET?.trim();
  return configured || EPHEMERAL_JWT_SECRET;
}

function isAuthConfigured(): boolean {
  if (process.env.NYAYAFLOW_AUTH_REQUIRED === 'false') return false;
  return true;
}

function decodePart(value: string): Record<string, unknown> | null {
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function signLocalJwt(user: AuthUser, ttlSeconds = 12 * 3600): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.user_id,
      email: user.email,
      full_name: user.full_name,
      role: 'authenticated',
      app_metadata: {
        role: user.role,
        ...(user.taluka_id ? { taluka_id: user.taluka_id } : {}),
      },
      iat: nowSec,
      exp: nowSec + ttlSeconds,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getJwtSigningSecret())
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

interface CachedVerifiedToken {
  secret: string;
  principal: NyayaPrincipal;
  expMs: number;
}

const MAX_VERIFIED_TOKEN_CACHE = 4096;
const verifiedTokenCache = new Map<string, CachedVerifiedToken>();

export function verifyBearer(value: string | undefined): NyayaPrincipal | null {
  const secret = getJwtSigningSecret();
  if (!secret || !value?.startsWith('Bearer ')) return null;
  const token = value.slice('Bearer '.length).trim();
  const nowMs = Date.now();

  const cached = verifiedTokenCache.get(token);
  if (cached) {
    if (cached.secret === secret && cached.expMs > nowMs) {
      return cached.principal;
    }
    verifiedTokenCache.delete(token);
  }

  const [encodedHeader, encodedPayload, encodedSignature] = token.split('.');
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null;
  const header = decodePart(encodedHeader);
  const payload = decodePart(encodedPayload);
  if (!header || !payload || header.alg !== 'HS256') return null;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64url');
  const expectedBytes = Buffer.from(expected);
  const signatureBytes = Buffer.from(encodedSignature);
  if (
    expectedBytes.length !== signatureBytes.length ||
    !crypto.timingSafeEqual(expectedBytes, signatureBytes)
  ) {
    return null;
  }
  const nowSeconds = nowMs / 1000;
  if (typeof payload.exp === 'number' && payload.exp < nowSeconds) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > nowSeconds) return null;
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) return null;

  // Trust only server-controlled app_metadata.role (safe for Supabase Auth + local tokens).
  // Never read user_metadata.role because end users can modify it themselves.
  const appMetadata =
    payload.app_metadata && typeof payload.app_metadata === 'object'
      ? (payload.app_metadata as Record<string, unknown>)
      : undefined;
  const appRole = typeof appMetadata?.role === 'string' ? appMetadata.role.toUpperCase() : undefined;
  const topLevelRole = typeof payload.role === 'string' ? payload.role.toUpperCase() : undefined;

  let role: NyayaRole = 'CITIZEN';
  if (appRole && VALID_ROLES.has(appRole as NyayaRole)) {
    role = appRole as NyayaRole;
  } else if (topLevelRole && VALID_ROLES.has(topLevelRole as NyayaRole)) {
    // Allow custom HS256 tokens signed with JWT secret; ignore Supabase's "authenticated"/"anon".
    role = topLevelRole as NyayaRole;
  }

  const rawTaluka =
    typeof appMetadata?.taluka_id === 'string'
      ? appMetadata.taluka_id.trim()
      : typeof payload.taluka_id === 'string'
      ? payload.taluka_id.trim()
      : undefined;

  const fullName =
    typeof payload.full_name === 'string' && payload.full_name.trim()
      ? payload.full_name.trim()
      : undefined;

  const principal: NyayaPrincipal = {
    userId: payload.sub,
    role,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    ...(fullName ? { fullName } : {}),
    ...(rawTaluka ? { talukaId: rawTaluka } : {}),
  };

  if (verifiedTokenCache.size >= MAX_VERIFIED_TOKEN_CACHE) {
    const oldest = verifiedTokenCache.keys().next().value;
    if (oldest !== undefined) verifiedTokenCache.delete(oldest);
  }
  const expMs =
    typeof payload.exp === 'number'
      ? Math.min(payload.exp * 1000, nowMs + 15 * 60_000)
      : nowMs + 60_000;
  verifiedTokenCache.set(token, { secret, principal, expMs });

  return principal;
}

export function authRequired(): boolean {
  return isAuthConfigured();
}

export function isStaffRole(role: NyayaRole | undefined): boolean {
  return (
    role === 'JUNIOR_OFFICER' ||
    role === 'OFFICER' ||
    role === 'SUPERVISOR' ||
    role === 'ADMIN'
  );
}

/**
 * Taluka-scoped officer check: ADMIN/SUPERVISOR have district-wide visibility across all 16 talukas;
 * a JUNIOR_OFFICER must carry a non-empty talukaId (fail closed if missing) and match grievanceTaluka;
 * an OFFICER with an explicit app_metadata.taluka_id claim is restricted to matching grievances.
 */
export function isAuthorizedForTaluka(
  principal: NyayaPrincipal | undefined,
  grievanceTaluka: string | undefined
): boolean {
  if (!isAuthConfigured()) return true;
  if (!principal) return false;
  if (principal.role === 'ADMIN' || principal.role === 'SUPERVISOR') return true;
  if (principal.role === 'JUNIOR_OFFICER') {
    if (!principal.talukaId?.trim()) return false;
    if (!grievanceTaluka?.trim()) return true;
    return principal.talukaId.trim().toLowerCase() === grievanceTaluka.trim().toLowerCase();
  }
  if (principal.role === 'OFFICER') {
    if (!principal.talukaId || !grievanceTaluka) return true;
    return principal.talukaId.trim().toLowerCase() === grievanceTaluka.trim().toLowerCase();
  }
  if (!principal.talukaId || !grievanceTaluka) return true;
  return principal.talukaId.trim().toLowerCase() === grievanceTaluka.trim().toLowerCase();
}

export function requirePrincipal(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthConfigured()) {
    next();
    return;
  }
  const principal = verifyBearer(req.header('authorization'));
  if (!principal) {
    res.status(401).json({
      ok: false,
      error: 'Authentication required. Please sign in to continue.',
      rule_id: 'RULE_AUTH_REQUIRED',
    });
    return;
  }
  req.nyayaPrincipal = principal;
  next();
}

export function requireMinimumRole(minimum: NyayaRole) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isAuthConfigured()) {
      next();
      return;
    }
    const principal = req.nyayaPrincipal;
    if (!principal || roleRank[principal.role] < roleRank[minimum]) {
      res.status(403).json({
        ok: false,
        error: 'Insufficient permissions for this operation.',
        rule_id: 'RULE_RBAC_DENY',
      });
      return;
    }
    next();
  };
}

export function principalActor(req: Request, fallback = 'AI_SYSTEM'): string {
  return req.nyayaPrincipal?.userId ?? fallback;
}

export function protectRouteByConvention(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthConfigured()) {
    next();
    return;
  }
  const path = req.path.toLowerCase().replace(/\/+$/,'');
  const method = req.method.toUpperCase();

  const publicAuth =
    (method === 'GET' && path === '/auth/config') ||
    (method === 'POST' &&
      (path === '/auth/setup' || path === '/auth/register' || path === '/auth/login'));

  const publicRead =
    method === 'GET' &&
    (path === '/health' ||
      path === '/observability/status' ||
      path === '/openapi.json' ||
      path === '/tools' ||
      path === '/categories' ||
      path === '/departments' ||
      path === '/policy/active' ||
      path === '/policy/schema' ||
      path === '/map/issues' ||
      path === '/map/filters' ||
      path === '/map/hotspots' ||
      path === '/anam/status' ||
      path === '/traces' ||
      path.startsWith('/traces/'));

  const publicAction =
    (method === 'POST' && (path === '/webhooks/telegram' || path === '/assistant/chat'));

  if (publicAuth || publicRead || publicAction) {
    const authHdr =
      typeof req.header === 'function'
        ? req.header('authorization')
        : typeof req.headers?.authorization === 'string'
          ? req.headers.authorization
          : undefined;
    const optionalPrincipal = verifyBearer(authHdr);
    if (optionalPrincipal) req.nyayaPrincipal = optionalPrincipal;
    next();
    return;
  }

  requirePrincipal(req, res, () => {
    const isUserManagementRoute = path === '/auth/users' || path.startsWith('/auth/users/');
    if (isUserManagementRoute) {
      requireMinimumRole('SUPERVISOR')(req, res, next);
      return;
    }

    const isAdminRoute =
      path.startsWith('/admin') ||
      path.startsWith('/safety-proof') ||
      path.startsWith('/demo/scenario') ||
      (method === 'PATCH' && path.startsWith('/categories/'));
    if (isAdminRoute) {
      requireMinimumRole('ADMIN')(req, res, next);
      return;
    }

    const isOfficerGrievanceMutation =
      (method === 'PATCH' && /^\/grievances\/[^/]+\/(assign|status)$/.test(path)) ||
      (method === 'POST' && /^\/grievances\/[^/]+\/(assign|counterfactual)$/.test(path));
    const isOfficerRoute =
      (method === 'POST' && path.startsWith('/traces/')) ||
      path.startsWith('/officer') ||
      path.startsWith('/approvals') ||
      path.startsWith('/incidents') ||
      path === '/work-orders' ||
      path === '/audit-logs' ||
      path === '/outbox' ||
      path === '/alerts' ||
      path === '/metrics' ||
      path === '/intelligence/incidents' ||
      path === '/intelligence/duplicates' ||
      path === '/intelligence/sla-risk' ||
      path === '/intelligence/bottlenecks' ||
      path === '/intelligence/recurring-hotspots' ||
      path === '/intelligence/dispute-memory' ||
      (method === 'POST' && path === '/intelligence/verify-image') ||
      isOfficerGrievanceMutation;
    if (isOfficerRoute) {
      requireMinimumRole('JUNIOR_OFFICER')(req, res, next);
      return;
    }

    if (path === '/tools/execute' && method === 'POST') {
      const requestedTool = typeof req.body?.tool_name === 'string' ? req.body.tool_name : '';
      if (!READ_ONLY_TOOLS.has(requestedTool)) {
        requireMinimumRole('JUNIOR_OFFICER')(req, res, next);
        return;
      }
    }
    next();
  });
}
