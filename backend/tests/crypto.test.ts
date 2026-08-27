import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, encrypt, decrypt, randomToken, sha256, generateBackupCodes, normalizeBackupCode, safeCompare } from '../src/lib/crypto.js';

describe('password hashing', () => {
  it('hashes and verifies a password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(hash, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(hash, 'wrong password')).toBe(false);
  });

  it('handles long passwords', async () => {
    const longPwd = 'a'.repeat(200);
    const hash = await hashPassword(longPwd);
    expect(await verifyPassword(hash, longPwd)).toBe(true);
  });

  it('rejects an invalid hash gracefully', async () => {
    expect(await verifyPassword('not-a-hash', 'whatever')).toBe(false);
  });
});

describe('AES-256-GCM roundtrip', () => {
  it('encrypts and decrypts plaintext', () => {
    const plaintext = 'JBSWY3DPEHPK3PXP'; // base32 example
    const payload = encrypt(plaintext);
    expect(payload.ciphertext).not.toBe(plaintext);
    expect(decrypt(payload)).toBe(plaintext);
  });

  it('produces a different IV each time', () => {
    const a = encrypt('same plaintext');
    const b = encrypt('same plaintext');
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it('fails to decrypt with wrong auth tag', () => {
    const payload = encrypt('secret');
    const tampered = { ...payload, tag: Buffer.alloc(16).toString('base64') };
    expect(() => decrypt(tampered)).toThrow();
  });
});

describe('randomToken', () => {
  it('returns hex of requested length', () => {
    expect(randomToken(16)).toMatch(/^[0-9a-f]{32}$/);
    expect(randomToken(32)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('produces different values on each call', () => {
    const a = randomToken();
    const b = randomToken();
    expect(a).not.toBe(b);
  });
});

describe('sha256', () => {
  it('produces a 64-char hex string', () => {
    expect(sha256('hello')).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  });
});

describe('safeCompare', () => {
  it('returns true for equal strings', () => {
    expect(safeCompare('abc', 'abc')).toBe(true);
  });
  it('returns false for different strings', () => {
    expect(safeCompare('abc', 'abd')).toBe(false);
  });
  it('returns false for different lengths', () => {
    expect(safeCompare('abc', 'abcd')).toBe(false);
  });
});

describe('generateBackupCodes', () => {
  it('returns the requested number of codes', () => {
    const codes = generateBackupCodes(10);
    expect(codes).toHaveLength(10);
  });

  it('returns unique codes', () => {
    const codes = generateBackupCodes(20);
    expect(new Set(codes).size).toBe(20);
  });

  it('uses a no-confusion alphabet', () => {
    const codes = generateBackupCodes(100);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    }
  });
});

describe('normalizeBackupCode', () => {
  it('removes spaces and dashes', () => {
    expect(normalizeBackupCode('abcd-efgh 1234')).toBe('ABCDEFGH1234');
  });
  it('uppercases', () => {
    expect(normalizeBackupCode('abcdefgh')).toBe('ABCDEFGH');
  });
});
