/**
 * TOTP (RFC 6238) implementation using `otpauth`.
 *
 * - Algorithm: SHA-1 (Google Authenticator default; SHA-256/512 also supported)
 * - Digits: 6
 * - Period: 30 seconds
 * - Window: ±1 step (90s tolerance for clock drift)
 *
 * Anti-replay: we track the last successful counter in the user record
 * and reject any code with a counter ≤ the last one used.
 */
import { TOTP, Secret } from 'otpauth';

const ISSUER = 'AdministradorDeRedes';

export function generateSecret(): string {
  // 160 bits is the standard size for SHA-1 TOTP.
  return new Secret({ size: 20 }).base32;
}

export interface TotpVerification {
  valid: boolean;
  counter?: number; // The counter that matched (for anti-replay)
  reason?: 'malformed' | 'expired' | 'replayed' | 'invalid';
}

export function verifyTotp(
  secretBase32: string,
  token: string,
  lastUsedCounter: number,
): TotpVerification {
  if (!/^\d{6}$/.test(token)) {
    return { valid: false, reason: 'malformed' };
  }

  const totp = new TOTP({
    issuer: ISSUER,
    secret: Secret.fromBase32(secretBase32),
    digits: 6,
    period: 30,
    algorithm: 'SHA1',
  });

  // `delta` is the difference between the provided code's counter and the
  // current one. `validate` returns the delta as a number, or null if
  // the code is invalid. Window 1 = ±1 step tolerance.
  const delta = totp.validate({ token, window: 1 });
  if (delta === null) {
    return { valid: false, reason: 'invalid' };
  }

  // The current period (counter) is `Math.floor(Date.now() / 30000)`.
  const currentCounter = Math.floor(Date.now() / 30_000);
  const matchedCounter = currentCounter + delta;

  if (matchedCounter <= lastUsedCounter) {
    // Replay or same-step reuse — the user already used this code.
    return { valid: false, reason: 'replayed' };
  }

  return { valid: true, counter: matchedCounter };
}

/**
 * Build the otpauth:// URL the user scans with their authenticator app.
 * Format: otpauth://totp/{issuer}:{label}?secret={base32}&issuer={issuer}&...
 */
export function buildOtpauthUrl(email: string, secretBase32: string): string {
  const totp = new TOTP({
    issuer: ISSUER,
    label: email,
    secret: Secret.fromBase32(secretBase32),
    digits: 6,
    period: 30,
    algorithm: 'SHA1',
  });
  return totp.toString();
}
