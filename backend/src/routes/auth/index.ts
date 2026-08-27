/**
 * Auth routes.
 *
 *  POST /api/v1/auth/login           — email + password → mfa_token OR tokens
 *  POST /api/v1/auth/login/mfa       — mfa_token + TOTP → tokens
 *  POST /api/v1/auth/refresh         — refresh_token → new pair
 *  POST /api/v1/auth/logout          — refresh_token → revoked
 *  GET  /api/v1/auth/me              — current user info
 *  POST /api/v1/auth/password/change — change password (revokes all sessions)
 *  POST /api/v1/auth/mfa/enroll      — start MFA enrollment, returns QR URL
 *  POST /api/v1/auth/mfa/confirm     — verify first TOTP, returns backup codes
 *  POST /api/v1/auth/mfa/backup-codes/regenerate — re-issue (requires password)
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  login,
  completeMfaLogin,
  rotateRefreshToken,
  revokeRefreshToken,
  changePassword,
  AuthError,
} from '../../services/authService.js';
import {
  startMfaEnrollment,
  confirmMfaEnrollment,
  regenerateBackupCodes,
} from '../../services/mfaService.js';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { eq } from 'drizzle-orm';
import { getUserPermissions } from '../../services/rbacService.js';

const REFRESH_COOKIE = 'adr_rt';

const LoginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(256),
});

const MfaLoginSchema = z.object({
  mfaToken: z.string().min(32).max(256),
  code: z.string().regex(/^\d{6}$/),
});

const RefreshSchema = z.object({
  refreshToken: z.string().min(32).max(256),
});

const ChangePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(12).max(256),
  })
  .strict();

const ConfirmMfaSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
});

const RegenerateBackupSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
  })
  .strict();

function getRequestMeta(req: { ip: string; headers: Record<string, unknown> }) {
  const ua = req.headers['user-agent'];
  return {
    ip: req.ip || null,
    userAgent: typeof ua === 'string' ? ua : null,
  };
}

function setRefreshCookie(req: any, reply: any, token: string) {
  // Use the request protocol (which respects X-Forwarded-Proto from
  // Caddy) instead of NODE_ENV. This way the cookie is marked Secure
  // only when the request actually came over HTTPS — so dev over HTTP
  // works, prod over HTTPS works, and you don't get the case where
  // a proxied HTTPS request reaches a backend that thinks it's HTTP.
  const isHttps = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';
  reply.setCookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax',
    path: '/api/v1/auth',
    maxAge: 30 * 24 * 60 * 60, // 30 days
  });
}

function clearRefreshCookie(reply: any) {
  reply.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
}

export default async function authRoutes(app: FastifyInstance) {
  // ----- Login (step 1) -----
  app.post('/auth/login', { config: { skipAuth: true } }, async (req, reply) => {
    const body = LoginSchema.parse(req.body);
    const { ip, userAgent } = getRequestMeta(req);
    try {
      const result = await login(body.email, body.password, ip, userAgent);
      if (result.status === 'mfa_required') {
        return reply.code(200).send({
          mfaRequired: true,
          mfaToken: result.mfaToken,
        });
      }
      // No MFA — set cookie and return
      setRefreshCookie(req, reply, result.refreshToken!);
      return reply.send({
        mfaRequired: false,
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        user: result.user,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(err.status).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  // ----- Login (step 2: TOTP) -----
  app.post('/auth/login/mfa', { config: { skipAuth: true } }, async (req, reply) => {
    const body = MfaLoginSchema.parse(req.body);
    const { ip, userAgent } = getRequestMeta(req);
    try {
      const result = await completeMfaLogin(body.mfaToken, body.code, ip, userAgent);
      setRefreshCookie(req, reply, result.refreshToken!);
      return reply.send({
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        user: result.user,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(err.status).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  // ----- Refresh -----
  app.post('/auth/refresh', { config: { skipAuth: true } }, async (req, reply) => {
    // Refresh token can come from cookie OR body (for non-browser clients)
    const cookieToken = (req as any).cookies?.[REFRESH_COOKIE];
    const body = RefreshSchema.safeParse(req.body);
    const presented = cookieToken || (body.success ? body.data.refreshToken : null);
    if (!presented) {
      return reply.code(400).send({ error: 'missing_refresh_token', message: 'No refresh token' });
    }
    const { ip, userAgent } = getRequestMeta(req);
    const result = await rotateRefreshToken(presented, ip, userAgent);
    if (!result) {
      clearRefreshCookie(reply);
      return reply.code(401).send({ error: 'invalid_refresh_token', message: 'Invalid or expired' });
    }
    setRefreshCookie(req, reply, result.refreshToken);
    return reply.send({
      accessToken: result.accessToken,
      expiresIn: result.expiresIn,
    });
  });

  // ----- Logout -----
  app.post('/auth/logout', { config: { skipAuth: true } }, async (req, reply) => {
    const cookieToken = (req as any).cookies?.[REFRESH_COOKIE];
    if (cookieToken) {
      await revokeRefreshToken(cookieToken);
    }
    clearRefreshCookie(reply);
    return reply.code(204).send();
  });

  // ----- /me -----
  app.get('/auth/me', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    const [user] = await db.select().from(users).where(eq(users.id, req.user.sub));
    if (!user) return reply.code(404).send({ error: 'not_found' });
    const perms = await getUserPermissions(user.id);
    return reply.send({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      mfaEnrolled: user.mfaEnrolledAt !== null,
      mfaEnrolledAt: user.mfaEnrolledAt,
      permissions: perms,
    });
  });

  // ----- Change password -----
  app.post('/auth/password/change', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    const body = ChangePasswordSchema.parse(req.body);
    try {
      await changePassword(req.user.sub, body.currentPassword, body.newPassword);
      clearRefreshCookie(reply);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(err.status).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  // ----- MFA: start enrollment -----
  app.post('/auth/mfa/enroll', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    const [user] = await db.select().from(users).where(eq(users.id, req.user.sub));
    if (!user) return reply.code(404).send({ error: 'not_found' });
    if (user.mfaEnrolledAt) {
      return reply.code(409).send({ error: 'mfa_already_enrolled', message: 'MFA already enrolled' });
    }
    const enrollment = await startMfaEnrollment(req.user.sub);
    return reply.send(enrollment);
  });

  // ----- MFA: confirm + backup codes -----
  app.post('/auth/mfa/confirm', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    const body = ConfirmMfaSchema.parse(req.body);
    try {
      const result = await confirmMfaEnrollment(req.user.sub, body.code);
      return reply.send(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'enrollment_failed';
      return reply.code(400).send({ error: 'mfa_enrollment_failed', message: msg });
    }
  });

  // ----- MFA: regenerate backup codes -----
  app.post('/auth/mfa/backup-codes/regenerate', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    const body = RegenerateBackupSchema.parse(req.body);
    try {
      const codes = await regenerateBackupCodes(req.user.sub, body.currentPassword);
      return reply.send({ backupCodes: codes });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'failed';
      return reply.code(400).send({ error: 'regenerate_failed', message: msg });
    }
  });
}
