/**
 * JWT signing/verification using RS256 (asymmetric).
 *
 * Keys can be provided in three ways:
 *   1. `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` env vars, holding PEM directly
 *      (newlines allowed, escaped as \n if needed).
 *   2. `JWT_PRIVATE_KEY_PATH` / `JWT_PUBLIC_KEY_PATH` env vars, pointing
 *      to PEM files on disk. This is the production-friendly path: keys
 *      are mounted as Docker secrets / volumes, not baked into env.
 *
 * Token claims:
 *   sub:    userId
 *   email:  user email
 *   perms:  array of permission scopes
 *   iat/exp: standard
 *
 * Access token lifetime: 15 minutes.
 */
import { readFileSync } from 'node:fs';
import { SignJWT, jwtVerify, importPKCS8, importSPKI, type KeyLike } from 'jose';
import { config } from '../config.js';

const ALG = 'RS256';
const ACCESS_TOKEN_TTL_SEC = 15 * 60;

export interface AccessTokenClaims {
  sub: string;
  email: string;
  perms: string[];
  iat: number;
  exp: number;
}

let cachedPrivateKey: KeyLike | null = null;
let cachedPublicKey: KeyLike | null = null;

function loadKeyFromEnvOrFile(envName: string, pathName: string): string {
  if (config[envName as keyof typeof config]) {
    return config[envName as keyof typeof config] as string;
  }
  const p = config[pathName as keyof typeof config];
  if (p) {
    return readFileSync(p as string, 'utf8');
  }
  throw new Error(`Neither ${envName} nor ${pathName} is set`);
}

async function getPrivateKey(): Promise<KeyLike> {
  if (cachedPrivateKey) return cachedPrivateKey;
  const pem = loadKeyFromEnvOrFile('JWT_PRIVATE_KEY', 'JWT_PRIVATE_KEY_PATH');
  cachedPrivateKey = await importPKCS8(pem, ALG);
  return cachedPrivateKey;
}

async function getPublicKey(): Promise<KeyLike> {
  if (cachedPublicKey) return cachedPublicKey;
  const pem = loadKeyFromEnvOrFile('JWT_PUBLIC_KEY', 'JWT_PUBLIC_KEY_PATH');
  cachedPublicKey = await importSPKI(pem, ALG);
  return cachedPublicKey;
}

export interface IssueAccessTokenInput {
  userId: string;
  email: string;
  permissions: string[];
}

export async function issueAccessToken(input: IssueAccessTokenInput): Promise<string> {
  const key = await getPrivateKey();
  return new SignJWT({ email: input.email, perms: input.permissions })
    .setProtectedHeader({ alg: ALG })
    .setSubject(input.userId)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SEC}s`)
    .sign(key);
}

export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  const key = await getPublicKey();
  const { payload } = await jwtVerify(token, key, { algorithms: [ALG] });
  if (typeof payload.sub !== 'string') throw new Error('Missing sub claim');
  if (typeof payload.email !== 'string') throw new Error('Missing email claim');
  if (!Array.isArray(payload.perms)) throw new Error('Missing perms claim');
  return {
    sub: payload.sub,
    email: payload.email,
    perms: payload.perms as string[],
    iat: payload.iat!,
    exp: payload.exp!,
  };
}

export const ACCESS_TOKEN_TTL = ACCESS_TOKEN_TTL_SEC;
