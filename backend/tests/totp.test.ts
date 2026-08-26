import { describe, it, expect } from 'vitest';
import { generateSecret, verifyTotp, buildOtpauthUrl } from '../src/lib/totp.js';
import { TOTP, Secret } from 'otpauth';

describe('TOTP', () => {
  it('generates a base32 secret of the right length', () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^[A-Z2-7]+=*$/);
    // 160 bits = 32 base32 chars (or 32 with padding stripped)
    expect(secret.replace(/=+$/, '').length).toBeGreaterThanOrEqual(32);
  });

  it('verifies a valid TOTP code generated with the same secret', () => {
    const secret = generateSecret();
    const totp = new TOTP({
      secret: Secret.fromBase32(secret),
      digits: 6,
      period: 30,
      algorithm: 'SHA1',
    });
    const code = totp.generate();
    const result = verifyTotp(secret, code, 0);
    expect(result.valid).toBe(true);
    expect(result.counter).toBeGreaterThan(0);
  });

  it('rejects a malformed code', () => {
    const secret = generateSecret();
    const result = verifyTotp(secret, 'abcdef', 0);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('malformed');
  });

  it('rejects an invalid code', () => {
    const secret = generateSecret();
    // Use a code from a different time bucket by passing lastUsedCounter far in the future
    const result = verifyTotp(secret, '000000', 0);
    expect(result.valid).toBe(false);
  });

  it('rejects a replayed code (same counter or earlier)', () => {
    const secret = generateSecret();
    const totp = new TOTP({
      secret: Secret.fromBase32(secret),
      digits: 6,
      period: 30,
      algorithm: 'SHA1',
    });
    const code = totp.generate();
    const currentCounter = Math.floor(Date.now() / 30_000);

    // First use should succeed
    const r1 = verifyTotp(secret, code, currentCounter - 1);
    expect(r1.valid).toBe(true);

    // Replay with lastUsedCounter = the counter we just used
    const r2 = verifyTotp(secret, code, r1.counter!);
    expect(r2.valid).toBe(false);
    expect(r2.reason).toBe('replayed');
  });

  it('builds a valid otpauth URL', () => {
    const secret = generateSecret();
    const url = buildOtpauthUrl('user@example.com', secret);
    expect(url).toMatch(/^otpauth:\/\/totp\//);
    expect(url).toContain(encodeURIComponent('user@example.com'));
    expect(url).toContain(`secret=${secret}`);
    expect(url).toContain('issuer=AdministradorDeRedes');
  });
});
