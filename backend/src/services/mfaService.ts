/**
 * MfaService — TOTP enrollment and backup code operations.
 *
 * Enrollment:
 *   1. Generate random 160-bit base32 secret
 *   2. Encrypt with AES-256-GCM and store on the user record
 *   3. Return { otpauthUrl, secret } to the client (client renders QR)
 *   4. User scans, types a code; client calls /auth/mfa/confirm
 *   5. /confirm verifies the code against the encrypted secret, marks
 *      mfa_enrolled_at, generates 10 backup codes, returns them ONCE
 *      (the client must show them and the user must save them)
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema.js';
import { encrypt, decrypt, generateBackupCodes, hashPassword } from '../lib/crypto.js';
import { generateSecret, buildOtpauthUrl, verifyTotp } from '../lib/totp.js';
import { verifyPassword } from '../lib/crypto.js';
import { logger } from '../logger.js';

export interface MfaEnrollment {
  secret: string; // base32, for manual entry fallback
  otpauthUrl: string;
}

export async function startMfaEnrollment(userId: string): Promise<MfaEnrollment> {
  const secret = generateSecret();
  const otpauthUrl = buildOtpauthUrlForUser(userId, secret);

  // Store the encrypted secret (still pending — not enrolled until /confirm)
  const enc = encrypt(secret);
  await db
    .update(users)
    .set({
      mfaSecretCiphertext: enc.ciphertext,
      mfaSecretIv: enc.iv,
      mfaSecretTag: enc.tag,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));

  return { secret, otpauthUrl };
}

function buildOtpauthUrlForUser(userId: string, secret: string): string {
  // Best-effort label; full URL built once we have the email.
  return buildOtpauthUrl(`user-${userId.slice(0, 8)}`, secret);
}

export interface MfaConfirmation {
  backupCodes: string[]; // returned ONCE
}

export async function confirmMfaEnrollment(
  userId: string,
  code: string,
): Promise<MfaConfirmation> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new Error('User not found');
  if (user.mfaEnrolledAt) throw new Error('MFA already enrolled');

  if (!user.mfaSecretCiphertext || !user.mfaSecretIv || !user.mfaSecretTag) {
    throw new Error('MFA enrollment not started');
  }

  const secret = decrypt({
    ciphertext: user.mfaSecretCiphertext,
    iv: user.mfaSecretIv,
    tag: user.mfaSecretTag,
  });

  const result = verifyTotp(secret, code, user.mfaLastUsedCounter);
  if (!result.valid) {
    throw new Error(`Invalid TOTP code: ${result.reason ?? 'unknown'}`);
  }

  const backupCodes = generateBackupCodes(10);
  const backupHashes = await Promise.all(backupCodes.map((c) => hashPassword(c)));

  await db
    .update(users)
    .set({
      mfaEnrolledAt: new Date(),
      mfaLastUsedCounter: result.counter!,
      mfaBackupCodesHashes: backupHashes,
      mfaBackupCodesGeneratedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));

  logger.info({ userId }, 'MFA enrolled');
  return { backupCodes };
}

export async function regenerateBackupCodes(
  userId: string,
  currentPassword: string,
): Promise<string[]> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new Error('User not found');
  if (!user.mfaEnrolledAt) throw new Error('MFA not enrolled');

  // Re-verify password to authorize this sensitive action
  const ok = await verifyPassword(user.passwordHash, currentPassword);
  if (!ok) throw new Error('Invalid password');

  const codes = generateBackupCodes(10);
  const hashes = await Promise.all(codes.map((c) => hashPassword(c)));
  await db
    .update(users)
    .set({
      mfaBackupCodesHashes: hashes,
      mfaBackupCodesGeneratedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));

  return codes;
}
