/**
 * AuthService — login, refresh, logout, password change.
 *
 * Login flow (no MFA):
 *   1. Look up user by lower(email)
 *   2. Verify Argon2id password hash
 *   3. On success: issue access token, persist hashed refresh token
 *   4. On failure: increment failed_login_count, lock after N attempts
 *
 * Login flow (with MFA):
 *   1-2. Same as above
 *   3. If user has MFA enrolled, create mfa_pending_login, return mfa_token
 *      The mfa_token is single-use, 5-minute TTL, bound to the user
 *   4. Client posts mfa_token + TOTP code to /auth/login/mfa
 *   5. Server verifies, then issues tokens
 */
import { eq, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users, refreshTokens, mfaPendingLogins } from '../db/schema.js';
import { hashPassword, verifyPassword, randomToken, sha256 } from '../lib/crypto.js';
import { issueAccessToken, ACCESS_TOKEN_TTL } from '../lib/jwt.js';
import { getUserPermissions } from './rbacService.js';
import { logger } from '../logger.js';

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const REFRESH_TOKEN_TTL_DAYS = 30;
const MFA_PENDING_TTL_MIN = 5;

export class AuthError extends Error {
  constructor(public code: string, message: string, public status: number = 400) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface LoginResult {
  status: 'authenticated' | 'mfa_required';
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  mfaToken?: string;
  user?: PublicUser;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  mfaEnrolled: boolean;
  roles: string[];
  permissions: string[];
}

function toPublicUser(row: typeof users.$inferSelect, roles: string[], permissions: string[]): PublicUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    mfaEnrolled: row.mfaEnrolledAt !== null,
    roles,
    permissions,
  };
}

export async function login(
  email: string,
  password: string,
  ip: string | null,
  userAgent: string | null,
): Promise<LoginResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${normalizedEmail}`);

  if (!user) {
    // Constant-time-ish: still hash a fake password to avoid timing leak
    await verifyPassword(
      '$argon2id$v=19$m=19456,t=2,p=1$YWFhYWFhYWFhYWFhYWFhYQ$Yh7m0Q6m0Q6m0Q6m0Q6m0Q6m0Q6m0Q6m0Q6m0Q6m0Q',
      password,
    ).catch(() => false);
    throw new AuthError('invalid_credentials', 'Invalid email or password', 401);
  }

  if (user.status !== 'active') {
    throw new AuthError('user_disabled', 'User account is disabled', 403);
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw new AuthError('user_locked', `Account locked until ${user.lockedUntil.toISOString()}`, 423);
  }

  const ok = await verifyPassword(user.passwordHash, password);
  if (!ok) {
    const newFailed = user.failedLoginCount + 1;
    const lockUntil =
      newFailed >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil;
    await db
      .update(users)
      .set({ failedLoginCount: newFailed, lockedUntil: lockUntil, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    throw new AuthError('invalid_credentials', 'Invalid email or password', 401);
  }

  // Reset failure count on success
  await db
    .update(users)
    .set({
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: new Date(),
      lastLoginIp: ip,
      updatedAt: new Date(),
    })
    .where(eq(users.id, user.id));

  const perms = await getUserPermissions(user.id);

  // If MFA is enrolled, return the mfa_token
  if (user.mfaEnrolledAt) {
    const mfaToken = randomToken(32);
    const expiresAt = new Date(Date.now() + MFA_PENDING_TTL_MIN * 60_000);
    await db.insert(mfaPendingLogins).values({
      token: sha256(mfaToken),
      userId: user.id,
      ip,
      userAgent,
      expiresAt,
    });
    return { status: 'mfa_required', mfaToken };
  }

  // No MFA: issue tokens directly
  const accessToken = await issueAccessToken({
    userId: user.id,
    email: user.email,
    permissions: perms,
  });
  const refreshToken = randomToken(32);
  await db.insert(refreshTokens).values({
    userId: user.id,
    tokenHash: sha256(refreshToken),
    userAgent,
    ip,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60_000),
  });

  // Resolve role names (we only had permission scopes from rbacService).
  // For Phase 1 we just say "user has permissions" — role list is fetched
  // explicitly when /me is called.
  return {
    status: 'authenticated',
    accessToken,
    refreshToken,
    expiresIn: ACCESS_TOKEN_TTL,
    user: toPublicUser(user, [], perms),
  };
}

/**
 * Complete MFA step of the login flow. Returns the same shape as a
 * non-MFA login.
 */
export async function completeMfaLogin(
  mfaToken: string,
  totp: string,
  ip: string | null,
  userAgent: string | null,
): Promise<Omit<LoginResult, 'status' | 'mfaToken'>> {
  const tokenHash = sha256(mfaToken);
  const [pending] = await db
    .select()
    .from(mfaPendingLogins)
    .where(eq(mfaPendingLogins.token, tokenHash));

  if (!pending || pending.consumedAt || pending.expiresAt < new Date()) {
    throw new AuthError('invalid_mfa_token', 'MFA challenge expired or invalid', 401);
  }

  if (pending.attempts >= 5) {
    await db.delete(mfaPendingLogins).where(eq(mfaPendingLogins.token, tokenHash));
    throw new AuthError('mfa_too_many_attempts', 'Too many MFA attempts, restart login', 429);
  }

  const [user] = await db.select().from(users).where(eq(users.id, pending.userId));
  if (!user) throw new AuthError('user_not_found', 'User not found', 404);

  if (!user.mfaSecretCiphertext || !user.mfaSecretIv || !user.mfaSecretTag) {
    throw new AuthError('mfa_not_enrolled', 'MFA not enrolled', 400);
  }

  const { decrypt } = await import('../lib/crypto.js');
  const secret = decrypt({
    ciphertext: user.mfaSecretCiphertext,
    iv: user.mfaSecretIv,
    tag: user.mfaSecretTag,
  });

  const { verifyTotp } = await import('../lib/totp.js');
  const result = verifyTotp(secret, totp, user.mfaLastUsedCounter);

  if (!result.valid) {
    await db
      .update(mfaPendingLogins)
      .set({ attempts: pending.attempts + 1 })
      .where(eq(mfaPendingLogins.token, tokenHash));
    throw new AuthError('invalid_totp', 'Invalid TOTP code', 401);
  }

  // Mark pending as consumed + update last-used counter
  await db
    .update(mfaPendingLogins)
    .set({ consumedAt: new Date() })
    .where(eq(mfaPendingLogins.token, tokenHash));
  await db
    .update(users)
    .set({
      mfaLastUsedCounter: result.counter!,
      lastLoginAt: new Date(),
      lastLoginIp: ip,
      updatedAt: new Date(),
    })
    .where(eq(users.id, user.id));

  const perms = await getUserPermissions(user.id);
  const accessToken = await issueAccessToken({
    userId: user.id,
    email: user.email,
    permissions: perms,
  });
  const refreshToken = randomToken(32);
  await db.insert(refreshTokens).values({
    userId: user.id,
    tokenHash: sha256(refreshToken),
    userAgent,
    ip,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60_000),
  });

  return {
    accessToken,
    refreshToken,
    expiresIn: ACCESS_TOKEN_TTL,
    user: toPublicUser(user, [], perms),
  };
}

/**
 * Refresh: rotate refresh token. Old token is revoked, new one is issued.
 * Returns null if the old token is invalid/expired/revoked.
 */
export async function rotateRefreshToken(
  presentedToken: string,
  ip: string | null,
  userAgent: string | null,
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number } | null> {
  const presentedHash = sha256(presentedToken);
  const [row] = await db.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, presentedHash));

  if (!row) return null;
  if (row.revokedAt) {
    // Possible token theft: revoke all tokens in the family
    await db.update(refreshTokens).set({ revokedAt: new Date() }).where(eq(refreshTokens.userId, row.userId));
    logger.warn({ userId: row.userId }, 'Refresh token reuse detected — revoked all tokens for user');
    return null;
  }
  if (row.expiresAt < new Date()) return null;

  // Issue new pair
  const perms = await getUserPermissions(row.userId);
  const [user] = await db.select().from(users).where(eq(users.id, row.userId));
  if (!user || user.status !== 'active') return null;

  const newAccess = await issueAccessToken({
    userId: user.id,
    email: user.email,
    permissions: perms,
  });
  const newRefresh = randomToken(32);

  const [inserted] = await db
    .insert(refreshTokens)
    .values({
      userId: user.id,
      tokenHash: sha256(newRefresh),
      userAgent,
      ip,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60_000),
    })
    .returning();

  // Revoke old, link replacement
  await db
    .update(refreshTokens)
    .set({ revokedAt: new Date(), replacedBy: inserted.id })
    .where(eq(refreshTokens.id, row.id));

  return { accessToken: newAccess, refreshToken: newRefresh, expiresIn: ACCESS_TOKEN_TTL };
}

export async function revokeRefreshToken(token: string): Promise<boolean> {
  const hash = sha256(token);
  const result = await db
    .update(refreshTokens)
    .set({ revokedAt: new Date() })
    .where(eq(refreshTokens.tokenHash, hash));
  return (result.rowCount ?? 0) > 0;
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new AuthError('user_not_found', 'User not found', 404);

  const ok = await verifyPassword(user.passwordHash, currentPassword);
  if (!ok) throw new AuthError('invalid_current_password', 'Current password is incorrect', 401);

  if (newPassword.length < 12) {
    throw new AuthError('weak_password', 'New password must be at least 12 characters', 400);
  }

  const newHash = await hashPassword(newPassword);
  await db
    .update(users)
    .set({ passwordHash: newHash, updatedAt: new Date() })
    .where(eq(users.id, userId));

  // Revoke all refresh tokens — password change should require re-login everywhere
  await db.update(refreshTokens).set({ revokedAt: new Date() }).where(eq(refreshTokens.userId, userId));
}

/** Garbage-collect expired pending MFA challenges. Called by a cron in production. */
export async function purgeExpiredMfaPending(): Promise<number> {
  const result = await db
    .delete(mfaPendingLogins)
    .where(lt(mfaPendingLogins.expiresAt, new Date()));
  return result.rowCount ?? 0;
}
