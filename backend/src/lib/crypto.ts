/**
 * Cryptography primitives used by auth, MFA, and token storage.
 *
 * - Argon2id for password hashing (memory-hard, resistant to GPU attacks)
 * - AES-256-GCM for symmetric encryption of MFA secrets at rest
 * - Random token generation (refresh tokens, mfa_pending tokens, backup codes)
 *
 * The `ENCRYPTION_KEY` env var is required in production. In dev, the server
 * refuses to start without it.
 */
import { randomBytes, createCipheriv, createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { hash as argonHash, verify as argonVerify, Algorithm } from '@node-rs/argon2';
import { config } from '../config.js';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12; // GCM standard
const TAG_BYTES = 16;

/** Argon2id parameters — OWASP 2024 recommendations. */
const ARGON2_OPTS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
} as const;

// =============================================================================
// Passwords
// =============================================================================

export async function hashPassword(password: string): Promise<string> {
  return argonHash(password, ARGON2_OPTS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argonVerify(hash, password);
  } catch {
    return false;
  }
}

// =============================================================================
// Symmetric encryption (AES-256-GCM)
// =============================================================================

function getEncryptionKey(): Buffer {
  if (!config.ENCRYPTION_KEY) {
    throw new Error('ENCRYPTION_KEY is not set. Generate one with: openssl rand -hex 32');
  }
  const key = Buffer.from(config.ENCRYPTION_KEY, 'hex');
  if (key.length !== 32) {
    throw new Error(`ENCRYPTION_KEY must be 32 bytes (64 hex chars). Got ${key.length} bytes.`);
  }
  return key;
}

export interface EncryptedPayload {
  ciphertext: string; // base64
  iv: string; // base64
  tag: string; // base64
}

export function encrypt(plaintext: string): EncryptedPayload {
  const key = getEncryptionKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: ct.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
  };
}

export function decrypt(payload: EncryptedPayload): string {
  const key = getEncryptionKey();
  const iv = Buffer.from(payload.iv, 'base64');
  const ct = Buffer.from(payload.ciphertext, 'base64');
  const tag = Buffer.from(payload.tag, 'base64');
  if (iv.length !== IV_BYTES) throw new Error('Invalid IV length');
  if (tag.length !== TAG_BYTES) throw new Error('Invalid auth tag length');
  const decipher = createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString('utf8');
}

// =============================================================================
// Random tokens
// =============================================================================

/** Hex-encoded random token (default 32 bytes → 64 hex chars). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('hex');
}

/** Constant-time string comparison. */
export function safeCompare(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

// =============================================================================
// Hashing for storage of opaque tokens (refresh tokens, backup codes)
// =============================================================================

export function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

// =============================================================================
// Backup codes (10 codes, 8 chars each, base32-ish alphabet)
// =============================================================================

/** Alphabet without ambiguous chars (no 0/O/1/I/L). */
const BACKUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateBackupCodes(count = 10): string[] {
  const codes: string[] = [];
  while (codes.length < count) {
    const buf = randomBytes(8);
    let code = '';
    for (let i = 0; i < 8; i++) {
      code += BACKUP_ALPHABET[buf[i] % BACKUP_ALPHABET.length];
    }
    // Dedupe
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** Normalize a backup code (trim, uppercase, remove spaces/dashes). */
export function normalizeBackupCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}
