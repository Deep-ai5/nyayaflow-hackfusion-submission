import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type {
  AuthConfigResponse,
  AuthUser,
  NyayaRole,
  PersistedUserAccount,
} from '../../../Other_Files/shared/types.ts';
import { persistence } from '../db/persistence.ts';
import { pgRepository } from '../db/pgRepository.ts';
import { broadcastClusterSync, onClusterSync } from '../cache/clusterIpc.ts';
import { authRequired, signLocalJwt, type NyayaPrincipal } from './auth.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STAFF_ROLES = new Set<NyayaRole>(['JUNIOR_OFFICER', 'OFFICER', 'SUPERVISOR', 'ADMIN']);

export class AuthServiceError extends Error {
  public readonly statusCode: number;
  public readonly ruleId: string;

  constructor(statusCode: number, message: string, ruleId = 'RULE_AUTH_DENIED') {
    super(message);
    this.statusCode = statusCode;
    this.ruleId = ruleId;
  }
}

const scryptAsync = promisify(crypto.scrypt) as (
  password: crypto.BinaryLike,
  salt: crypto.BinaryLike,
  keylen: number
) => Promise<Buffer>;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const storedBytes = Buffer.from(hexHash, 'hex');
    if (derived.length !== storedBytes.length) return false;
    return crypto.timingSafeEqual(derived, storedBytes);
  } catch {
    return false;
  }
}

export async function verifyPasswordAsync(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const derived = await scryptAsync(password, salt, 64);
    const storedBytes = Buffer.from(hexHash, 'hex');
    if (derived.length !== storedBytes.length) return false;
    return crypto.timingSafeEqual(derived, storedBytes);
  } catch {
    return false;
  }
}

function timingSafeSecretEqual(candidate: string, envSecret: string): boolean {
  const hashA = crypto.createHash('sha256').update(candidate).digest();
  const hashB = crypto.createHash('sha256').update(envSecret).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function sanitizeUser(record: PersistedUserAccount): AuthUser {
  const { password_hash: _omit, ...clean } = record;
  return clean;
}

function normalizeEmail(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function validateCredentials(
  emailRaw: unknown,
  fullNameRaw: unknown,
  passwordRaw: unknown
): { email: string; fullName: string; password: string } {
  const email = normalizeEmail(emailRaw);
  const fullName = typeof fullNameRaw === 'string' ? fullNameRaw.trim() : '';
  const password = typeof passwordRaw === 'string' ? passwordRaw : '';
  if (!EMAIL_RE.test(email)) {
    throw new AuthServiceError(400, 'Please enter a valid email address.', 'RULE_AUTH_INVALID_EMAIL');
  }
  if (fullName.length < 2 || fullName.length > 80) {
    throw new AuthServiceError(400, 'Full name must be between 2 and 80 characters.', 'RULE_AUTH_INVALID_NAME');
  }
  if (password.length < 8 || password.length > 128) {
    throw new AuthServiceError(400, 'Password must be at least 8 characters long.', 'RULE_AUTH_WEAK_PASSWORD');
  }
  return { email, fullName, password };
}

class NyayaUserService {
  private readonly usersById = new Map<string, PersistedUserAccount>();
  private readonly userIdByEmail = new Map<string, string>();
  private adminSetupLock = false;

  constructor() {
    onClusterSync((kind, payload) => {
      if (kind === 'user_account' && payload && typeof payload === 'object') {
        this.hydrateUsers([payload as PersistedUserAccount]);
      }
    });
  }

  public resetForTests(): void {
    this.usersById.clear();
    this.userIdByEmail.clear();
    this.adminSetupLock = false;
  }

  public hydrateUsers(users: PersistedUserAccount[]): void {
    for (const u of users) {
      if (!u?.user_id || !u?.email || !u?.password_hash) continue;
      const email = u.email.trim().toLowerCase();
      const normalized: PersistedUserAccount = {
        ...u,
        email,
      };
      this.usersById.set(normalized.user_id, normalized);
      this.userIdByEmail.set(email, normalized.user_id);
      if (normalized.role === 'ADMIN') {
        this.adminSetupLock = true;
      }
    }
  }

  public getConfiguredAdminEmail(): string {
    return (
      process.env.NYAYAFLOW_ADMIN_EMAIL?.trim().toLowerCase() || 'judge@example.invalid'
    );
  }

  public hasEnvAdminPasscode(): boolean {
    return Boolean(process.env.NYAYAFLOW_ADMIN_PASSCODE?.trim());
  }

  public hasAdminAccount(): boolean {
    if (this.hasEnvAdminPasscode()) return true;
    if (this.adminSetupLock) return true;
    for (const user of this.usersById.values()) {
      if (user.role === 'ADMIN') return true;
    }
    return false;
  }

  public getAuthConfig(): AuthConfigResponse {
    const supabaseUrl = process.env.SUPABASE_URL?.trim().replace(/\/$/, '') || '';
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim() || '';
    const supabaseJwtSecret = process.env.SUPABASE_JWT_SECRET?.trim() || '';
    const supabaseAuthEnabled = Boolean(supabaseUrl && supabaseAnonKey && supabaseJwtSecret);
    const firstRunRequired = !this.hasAdminAccount();

    return {
      auth_enforced: authRequired(),
      first_run_setup_required: firstRunRequired,
      admin_env_configured: this.hasEnvAdminPasscode(),
      supabase_auth_enabled: supabaseAuthEnabled,
      ...(supabaseAuthEnabled
        ? { supabase_url: supabaseUrl, supabase_anon_key: supabaseAnonKey }
        : {}),
      ...(firstRunRequired ? { suggested_admin_email: this.getConfiguredAdminEmail() } : {}),
    };
  }

  public claimFirstRunAdmin(input: {
    email?: unknown;
    full_name?: unknown;
    password?: unknown;
  }): { token: string; user: AuthUser } {
    if (this.hasAdminAccount()) {
      throw new AuthServiceError(
        409,
        'Developer/Admin setup has already been completed or configured via environment secrets.',
        'RULE_SETUP_LOCKED'
      );
    }

    const { email, fullName, password } = validateCredentials(
      input.email,
      input.full_name,
      input.password
    );
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    this.adminSetupLock = true;
    const user: PersistedUserAccount = {
      user_id: `ADM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      email,
      full_name: fullName,
      role: 'ADMIN',
      taluka_id: null,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
      password_hash: hashPassword(password),
    };
    this.usersById.set(user.user_id, user);
    this.userIdByEmail.set(email, user.user_id);
    persistence.persistUserAccount(user);
    broadcastClusterSync('user_account', user);

    const clean = sanitizeUser(user);
    return { token: signLocalJwt(clean), user: clean };
  }

  public registerCitizen(input: {
    email?: unknown;
    full_name?: unknown;
    password?: unknown;
  }): { token: string; user: AuthUser } {
    const { email, fullName, password } = validateCredentials(
      input.email,
      input.full_name,
      input.password
    );
    if (this.hasEnvAdminPasscode() && email === this.getConfiguredAdminEmail()) {
      throw new AuthServiceError(
        409,
        'This email is reserved for administrator access.',
        'RULE_RESERVED_ADMIN_EMAIL'
      );
    }
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    // Role is strictly locked server-side to CITIZEN regardless of client payload.
    const user: PersistedUserAccount = {
      user_id: `CIT-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
      email,
      full_name: fullName,
      role: 'CITIZEN',
      taluka_id: null,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
      password_hash: hashPassword(password),
    };
    this.usersById.set(user.user_id, user);
    this.userIdByEmail.set(email, user.user_id);
    persistence.persistUserAccount(user);
    broadcastClusterSync('user_account', user);

    const clean = sanitizeUser(user);
    return { token: signLocalJwt(clean), user: clean };
  }

  public loginWithPassword(input: {
    email?: unknown;
    password?: unknown;
  }): { token: string; user: AuthUser } {
    const email = normalizeEmail(input.email);
    const password = typeof input.password === 'string' ? input.password : '';
    if (!email || !password) {
      throw new AuthServiceError(400, 'Email and password are required.', 'RULE_AUTH_MISSING_FIELDS');
    }

    const envPasscode = process.env.NYAYAFLOW_ADMIN_PASSCODE?.trim();
    if (envPasscode && email === this.getConfiguredAdminEmail()) {
      if (timingSafeSecretEqual(password, envPasscode)) {
        const envUser: AuthUser = {
          user_id: 'ADM-ENV-01',
          email,
          full_name: 'District Developer Admin',
          role: 'ADMIN',
          taluka_id: null,
          auth_provider: 'env_admin',
          created_at: new Date().toISOString(),
        };
        return { token: signLocalJwt(envUser), user: envUser };
      }
      throw new AuthServiceError(401, 'Invalid email or password.', 'RULE_AUTH_INVALID_CREDENTIALS');
    }

    const userId = this.userIdByEmail.get(email);
    const stored = userId ? this.usersById.get(userId) : undefined;
    if (!stored || !verifyPassword(password, stored.password_hash)) {
      throw new AuthServiceError(401, 'Invalid email or password.', 'RULE_AUTH_INVALID_CREDENTIALS');
    }

    const clean = sanitizeUser(stored);
    return { token: signLocalJwt(clean), user: clean };
  }

  public createStaffUser(
    input: {
      email?: unknown;
      full_name?: unknown;
      password?: unknown;
      role?: unknown;
      taluka_id?: unknown;
    },
    callerRole?: NyayaRole
  ): AuthUser {
    const requestedRole =
      typeof input.role === 'string' ? input.role.trim().toUpperCase() : 'OFFICER';
    if (!STAFF_ROLES.has(requestedRole as NyayaRole)) {
      throw new AuthServiceError(
        400,
        'Staff role must be JUNIOR_OFFICER, OFFICER, SUPERVISOR, or ADMIN.',
        'RULE_INVALID_STAFF_ROLE'
      );
    }
    if (callerRole && callerRole !== 'ADMIN') {
      if (callerRole !== 'SUPERVISOR') {
        throw new AuthServiceError(
          403,
          'Only Supervisor or Admin accounts can provision staff.',
          'RULE_RBAC_HIERARCHY_DENY'
        );
      }
      if (requestedRole !== 'JUNIOR_OFFICER' && requestedRole !== 'OFFICER') {
        throw new AuthServiceError(
          403,
          'Supervisors can only provision Junior Officer or Officer accounts.',
          'RULE_RBAC_HIERARCHY_DENY'
        );
      }
    }

    const { email, fullName, password } = validateCredentials(
      input.email,
      input.full_name,
      input.password
    );
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    const talukaId =
      (requestedRole === 'JUNIOR_OFFICER' || requestedRole === 'OFFICER') &&
      typeof input.taluka_id === 'string' &&
      input.taluka_id.trim()
        ? input.taluka_id.trim()
        : null;
    if (requestedRole === 'JUNIOR_OFFICER' && !talukaId) {
      throw new AuthServiceError(
        400,
        'Junior Officers must be assigned to a specific taluka.',
        'RULE_TALUKA_REQUIRED'
      );
    }

    const prefix =
      requestedRole === 'ADMIN'
        ? 'ADM'
        : requestedRole === 'SUPERVISOR'
        ? 'SUP'
        : requestedRole === 'JUNIOR_OFFICER'
        ? 'JR'
        : 'OFF';

    const user: PersistedUserAccount = {
      user_id: `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      email,
      full_name: fullName,
      role: requestedRole as NyayaRole,
      taluka_id: talukaId,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
      password_hash: hashPassword(password),
    };
    this.usersById.set(user.user_id, user);
    this.userIdByEmail.set(email, user.user_id);
    if (user.role === 'ADMIN') {
      this.adminSetupLock = true;
    }
    persistence.persistUserAccount(user);
    broadcastClusterSync('user_account', user);
    return sanitizeUser(user);
  }

  public updateStaffUser(
    userId: string,
    input: { role?: unknown; taluka_id?: unknown },
    callerRole?: NyayaRole
  ): AuthUser {
    const existing = this.usersById.get(userId);
    if (!existing) {
      throw new AuthServiceError(404, 'Staff user not found.', 'RULE_USER_NOT_FOUND');
    }

    if (callerRole && callerRole !== 'ADMIN') {
      if (callerRole !== 'SUPERVISOR') {
        throw new AuthServiceError(
          403,
          'Only Supervisor or Admin accounts can modify staff.',
          'RULE_RBAC_HIERARCHY_DENY'
        );
      }
      if (existing.role === 'SUPERVISOR' || existing.role === 'ADMIN') {
        throw new AuthServiceError(
          403,
          'Supervisors cannot modify Supervisor or Admin accounts.',
          'RULE_RBAC_HIERARCHY_DENY'
        );
      }
    }

    let nextRole: NyayaRole = existing.role;
    if (input.role !== undefined) {
      const requestedRole = typeof input.role === 'string' ? input.role.trim().toUpperCase() : '';
      if (!STAFF_ROLES.has(requestedRole as NyayaRole)) {
        throw new AuthServiceError(
          400,
          'Staff role must be JUNIOR_OFFICER, OFFICER, SUPERVISOR, or ADMIN.',
          'RULE_INVALID_STAFF_ROLE'
        );
      }
      if (
        callerRole &&
        callerRole !== 'ADMIN' &&
        requestedRole !== 'JUNIOR_OFFICER' &&
        requestedRole !== 'OFFICER'
      ) {
        throw new AuthServiceError(
          403,
          'Supervisors can only assign Junior Officer or Officer roles.',
          'RULE_RBAC_HIERARCHY_DENY'
        );
      }
      nextRole = requestedRole as NyayaRole;
    }

    const rawTaluka =
      input.taluka_id !== undefined
        ? typeof input.taluka_id === 'string' && input.taluka_id.trim()
          ? input.taluka_id.trim()
          : null
        : existing.taluka_id ?? null;

    if (nextRole === 'JUNIOR_OFFICER' && !rawTaluka) {
      throw new AuthServiceError(
        400,
        'Junior Officers must be assigned to a specific taluka.',
        'RULE_TALUKA_REQUIRED'
      );
    }

    const nextTalukaId =
      nextRole === 'JUNIOR_OFFICER' || nextRole === 'OFFICER' ? rawTaluka : null;

    const updated: PersistedUserAccount = {
      ...existing,
      role: nextRole,
      taluka_id: nextTalukaId,
    };
    this.usersById.set(updated.user_id, updated);
    if (updated.role === 'ADMIN') {
      this.adminSetupLock = true;
    }
    persistence.persistUserAccount(updated);
    broadcastClusterSync('user_account', updated);
    return sanitizeUser(updated);
  }

  public listUsersSanitized(): AuthUser[] {
    return Array.from(this.usersById.values())
      .map(sanitizeUser)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  public resolveAuthenticatedUser(principal: NyayaPrincipal): AuthUser {
    const existing = this.usersById.get(principal.userId);
    if (existing) {
      return sanitizeUser(existing);
    }
    return {
      user_id: principal.userId,
      email: principal.email ?? `${principal.userId.toLowerCase()}@nyayaflow.local`,
      full_name: principal.fullName ?? principal.email ?? principal.userId,
      role: principal.role,
      taluka_id: principal.talukaId ?? null,
      auth_provider: principal.userId === 'ADM-ENV-01' ? 'env_admin' : 'supabase',
      created_at: new Date().toISOString(),
    };
  }

  public async syncFromPostgres(): Promise<void> {
    if (!pgRepository.isEnabled) return;
    const pgUsers = await pgRepository.listUserAccounts();
    if (pgUsers.length > 0) {
      this.hydrateUsers(pgUsers);
    }
  }

  public async getAuthConfigAsync(): Promise<AuthConfigResponse> {
    if (!this.hasAdminAccount() && pgRepository.isEnabled) {
      await this.syncFromPostgres();
    }
    return this.getAuthConfig();
  }

  public async claimFirstRunAdminAsync(input: {
    email?: unknown;
    full_name?: unknown;
    password?: unknown;
  }): Promise<{ token: string; user: AuthUser }> {
    if (pgRepository.isEnabled) {
      await this.syncFromPostgres();
    }
    if (this.hasAdminAccount()) {
      throw new AuthServiceError(
        409,
        'Developer/Admin setup has already been completed or configured via environment secrets.',
        'RULE_SETUP_LOCKED'
      );
    }

    const { email, fullName, password } = validateCredentials(
      input.email,
      input.full_name,
      input.password
    );
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    const passwordHash = await hashPasswordAsync(password);
    if (this.hasAdminAccount()) {
      throw new AuthServiceError(
        409,
        'Developer/Admin setup has already been completed or configured via environment secrets.',
        'RULE_SETUP_LOCKED'
      );
    }
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    this.adminSetupLock = true;
    const user: PersistedUserAccount = {
      user_id: `ADM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      email,
      full_name: fullName,
      role: 'ADMIN',
      taluka_id: null,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
      password_hash: passwordHash,
    };
    this.usersById.set(user.user_id, user);
    this.userIdByEmail.set(email, user.user_id);
    persistence.persistUserAccount(user);
    broadcastClusterSync('user_account', user);
    if (pgRepository.isEnabled) {
      await pgRepository.upsertUserAccount(user);
    }

    const clean = sanitizeUser(user);
    return { token: signLocalJwt(clean), user: clean };
  }

  public async registerCitizenAsync(input: {
    email?: unknown;
    full_name?: unknown;
    password?: unknown;
  }): Promise<{ token: string; user: AuthUser }> {
    const { email, fullName, password } = validateCredentials(
      input.email,
      input.full_name,
      input.password
    );
    if (this.hasEnvAdminPasscode() && email === this.getConfiguredAdminEmail()) {
      throw new AuthServiceError(
        409,
        'This email is reserved for administrator access.',
        'RULE_RESERVED_ADMIN_EMAIL'
      );
    }
    if (pgRepository.isEnabled && email && !this.userIdByEmail.has(email)) {
      const existing = await pgRepository.findUserByEmail(email);
      if (existing) this.hydrateUsers([existing]);
    }
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    const passwordHash = await hashPasswordAsync(password);
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    // Role is strictly locked server-side to CITIZEN regardless of client payload.
    const user: PersistedUserAccount = {
      user_id: `CIT-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
      email,
      full_name: fullName,
      role: 'CITIZEN',
      taluka_id: null,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
      password_hash: passwordHash,
    };
    this.usersById.set(user.user_id, user);
    this.userIdByEmail.set(email, user.user_id);
    persistence.persistUserAccount(user);
    broadcastClusterSync('user_account', user);
    if (pgRepository.isEnabled) {
      await pgRepository.upsertUserAccount(user);
    }

    const clean = sanitizeUser(user);
    return { token: signLocalJwt(clean), user: clean };
  }

  public async loginWithPasswordAsync(input: {
    email?: unknown;
    password?: unknown;
  }): Promise<{ token: string; user: AuthUser }> {
    const email = normalizeEmail(input.email);
    const password = typeof input.password === 'string' ? input.password : '';
    if (!email || !password) {
      throw new AuthServiceError(400, 'Email and password are required.', 'RULE_AUTH_MISSING_FIELDS');
    }

    const envPasscode = process.env.NYAYAFLOW_ADMIN_PASSCODE?.trim();
    if (envPasscode && email === this.getConfiguredAdminEmail()) {
      if (timingSafeSecretEqual(password, envPasscode)) {
        const envUser: AuthUser = {
          user_id: 'ADM-ENV-01',
          email,
          full_name: 'District Developer Admin',
          role: 'ADMIN',
          taluka_id: null,
          auth_provider: 'env_admin',
          created_at: new Date().toISOString(),
        };
        return { token: signLocalJwt(envUser), user: envUser };
      }
      throw new AuthServiceError(401, 'Invalid email or password.', 'RULE_AUTH_INVALID_CREDENTIALS');
    }

    if (pgRepository.isEnabled && email && !this.userIdByEmail.has(email)) {
      const existing = await pgRepository.findUserByEmail(email);
      if (existing) this.hydrateUsers([existing]);
    }

    const userId = this.userIdByEmail.get(email);
    const stored = userId ? this.usersById.get(userId) : undefined;
    if (!stored || !(await verifyPasswordAsync(password, stored.password_hash))) {
      throw new AuthServiceError(401, 'Invalid email or password.', 'RULE_AUTH_INVALID_CREDENTIALS');
    }

    const clean = sanitizeUser(stored);
    return { token: signLocalJwt(clean), user: clean };
  }

  public async createStaffUserAsync(
    input: {
      email?: unknown;
      full_name?: unknown;
      password?: unknown;
      role?: unknown;
      taluka_id?: unknown;
    },
    callerRole?: NyayaRole
  ): Promise<AuthUser> {
    const requestedRole =
      typeof input.role === 'string' ? input.role.trim().toUpperCase() : 'OFFICER';
    if (!STAFF_ROLES.has(requestedRole as NyayaRole)) {
      throw new AuthServiceError(
        400,
        'Staff role must be JUNIOR_OFFICER, OFFICER, SUPERVISOR, or ADMIN.',
        'RULE_INVALID_STAFF_ROLE'
      );
    }
    if (callerRole && callerRole !== 'ADMIN') {
      if (callerRole !== 'SUPERVISOR') {
        throw new AuthServiceError(
          403,
          'Only Supervisor or Admin accounts can provision staff.',
          'RULE_RBAC_HIERARCHY_DENY'
        );
      }
      if (requestedRole !== 'JUNIOR_OFFICER' && requestedRole !== 'OFFICER') {
        throw new AuthServiceError(
          403,
          'Supervisors can only provision Junior Officer or Officer accounts.',
          'RULE_RBAC_HIERARCHY_DENY'
        );
      }
    }

    const { email, fullName, password } = validateCredentials(
      input.email,
      input.full_name,
      input.password
    );
    if (pgRepository.isEnabled && email && !this.userIdByEmail.has(email)) {
      const existing = await pgRepository.findUserByEmail(email);
      if (existing) this.hydrateUsers([existing]);
    }
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    const talukaId =
      (requestedRole === 'JUNIOR_OFFICER' || requestedRole === 'OFFICER') &&
      typeof input.taluka_id === 'string' &&
      input.taluka_id.trim()
        ? input.taluka_id.trim()
        : null;
    if (requestedRole === 'JUNIOR_OFFICER' && !talukaId) {
      throw new AuthServiceError(
        400,
        'Junior Officers must be assigned to a specific taluka.',
        'RULE_TALUKA_REQUIRED'
      );
    }

    const passwordHash = await hashPasswordAsync(password);
    if (this.userIdByEmail.has(email)) {
      throw new AuthServiceError(409, 'An account with this email already exists.', 'RULE_DUPLICATE_EMAIL');
    }

    const prefix =
      requestedRole === 'ADMIN'
        ? 'ADM'
        : requestedRole === 'SUPERVISOR'
        ? 'SUP'
        : requestedRole === 'JUNIOR_OFFICER'
        ? 'JR'
        : 'OFF';

    const user: PersistedUserAccount = {
      user_id: `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      email,
      full_name: fullName,
      role: requestedRole as NyayaRole,
      taluka_id: talukaId,
      auth_provider: 'local',
      created_at: new Date().toISOString(),
      password_hash: passwordHash,
    };
    this.usersById.set(user.user_id, user);
    this.userIdByEmail.set(email, user.user_id);
    if (user.role === 'ADMIN') {
      this.adminSetupLock = true;
    }
    persistence.persistUserAccount(user);
    broadcastClusterSync('user_account', user);
    if (pgRepository.isEnabled) {
      await pgRepository.upsertUserAccount(user);
    }
    return sanitizeUser(user);
  }

  public async updateStaffUserAsync(
    userId: string,
    input: { role?: unknown; taluka_id?: unknown },
    callerRole?: NyayaRole
  ): Promise<AuthUser> {
    if (pgRepository.isEnabled) {
      await this.syncFromPostgres();
    }
    const user = this.updateStaffUser(userId, input, callerRole);
    const fullRecord = this.usersById.get(user.user_id);
    if (fullRecord && pgRepository.isEnabled) {
      await pgRepository.upsertUserAccount(fullRecord);
    }
    return user;
  }

  public async listUsersSanitizedAsync(): Promise<AuthUser[]> {
    if (pgRepository.isEnabled) {
      await this.syncFromPostgres();
    }
    return this.listUsersSanitized();
  }
}

export const userService = new NyayaUserService();
