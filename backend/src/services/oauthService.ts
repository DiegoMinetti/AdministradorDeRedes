/**
 * OAuth service for Instagram (and future platforms).
 *
 * Flow:
 *   1. User clicks "Connect Instagram" → /api/v1/oauth/instagram/start
 *   2. We generate a random state, persist (oauth_states table) with userId,
 *      redirect browser to Meta's authorize URL.
 *   3. User approves on Meta, Meta redirects back to
 *      /api/v1/oauth/instagram/callback?code=...&state=...
 *   4. We verify the state, exchange code for short-lived token, convert to
 *      long-lived, fetch the IG Business user info, and persist in
 *      connected_accounts with the token encrypted.
 *   5. Frontend polls /api/v1/accounts and sees the new connection.
 */
import { eq, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { oauthStates, connectedAccounts } from '../db/schema.js';
import { encrypt, decrypt, randomToken } from '../lib/crypto.js';
import { logger } from '../logger.js';
import {
  getOAuthAuthorizeUrl,
  exchangeCodeForShortLivedToken,
  getLongLivedToken,
  getIgUser,
  refreshLongLivedToken,
} from '../adapters/instagramGraph.js';
import { config } from '../config.js';

const STATE_TTL_MIN = 10;

export class OAuthError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
    this.name = 'OAuthError';
  }
}

/** Step 1: generate a state, persist, return the Meta authorize URL. */
export async function startInstagramOAuth(userId: string): Promise<{ url: string; state: string }> {
  if (!config.META_APP_ID) {
    throw new OAuthError('meta_not_configured', 'META_APP_ID is not set in env', 500);
  }
  const state = randomToken(32);
  await db.insert(oauthStates).values({
    state,
    userId,
    platform: 'instagram',
    expiresAt: new Date(Date.now() + STATE_TTL_MIN * 60_000),
  });
  return { url: getOAuthAuthorizeUrl(state), state };
}

/** Step 4: exchange the code, persist the long-lived token. */
export async function completeInstagramOAuth(
  userId: string,
  state: string,
  code: string,
): Promise<{ accountId: string; handle: string }> {
  // Verify the state
  const [row] = await db.select().from(oauthStates).where(eq(oauthStates.state, state));
  if (!row || row.consumedAt || row.expiresAt < new Date() || row.userId !== userId) {
    throw new OAuthError('invalid_state', 'OAuth state is invalid or expired', 400);
  }
  if (row.platform !== 'instagram') {
    throw new OAuthError('wrong_platform', `Expected instagram, got ${row.platform}`, 400);
  }
  // Mark consumed (single-use, even though the state TTL hasn't fully expired)
  await db
    .update(oauthStates)
    .set({ consumedAt: new Date() })
    .where(eq(oauthStates.state, state));

  // Exchange code → short-lived token
  const short = await exchangeCodeForShortLivedToken(code);
  // Convert → long-lived token (60 days)
  const long = await getLongLivedToken(short.access_token);
  // Get the IG Business user info
  const igUser = await getIgUser(short.user_id, long.access_token);

  // Encrypt and store
  const enc = encrypt(long.access_token);
  await db
    .insert(connectedAccounts)
    .values({
      ownerUserId: userId,
      platform: 'instagram',
      externalAccountId: igUser.id,
      handle: igUser.username,
      displayName: igUser.name ?? null,
      avatarUrl: igUser.profile_picture_url ?? null,
      accessTokenCiphertext: enc.ciphertext,
      accessTokenIv: enc.iv,
      accessTokenTag: enc.tag,
      tokenType: 'long-lived',
      scopes: config.META_OAUTH_SCOPES.split(',').map((s) => s.trim()).filter(Boolean),
      tokenExpiresAt: new Date(Date.now() + long.expires_in * 1000),
      lastSyncedAt: new Date(),
      status: 'active',
    })
    .onConflictDoUpdate({
      target: [connectedAccounts.platform, connectedAccounts.externalAccountId],
      set: {
        accessTokenCiphertext: enc.ciphertext,
        accessTokenIv: enc.iv,
        accessTokenTag: enc.tag,
        tokenType: 'long-lived',
        scopes: config.META_OAUTH_SCOPES.split(',').map((s) => s.trim()).filter(Boolean),
        tokenExpiresAt: new Date(Date.now() + long.expires_in * 1000),
        lastSyncedAt: new Date(),
        status: 'active',
        updatedAt: new Date(),
      },
    });

  logger.info({ userId, igUserId: igUser.id, handle: igUser.username }, 'Instagram connected');
  return { accountId: igUser.id, handle: igUser.username };
}

/** Refresh a long-lived token. Extends the 60-day window. */
export async function refreshAccountToken(accountId: string): Promise<{ expiresAt: Date }> {
  const [account] = await db
    .select()
    .from(connectedAccounts)
    .where(eq(connectedAccounts.id, accountId));
  if (!account) throw new OAuthError('account_not_found', 'Account not found', 404);

  const token = decrypt({
    ciphertext: account.accessTokenCiphertext,
    iv: account.accessTokenIv,
    tag: account.accessTokenTag,
  });

  try {
    const refreshed = await refreshLongLivedToken(token);
    const enc = encrypt(refreshed.access_token);
    const expiresAt = new Date(Date.now() + refreshed.expires_in * 1000);
    await db
      .update(connectedAccounts)
      .set({
        accessTokenCiphertext: enc.ciphertext,
        accessTokenIv: enc.iv,
        accessTokenTag: enc.tag,
        tokenExpiresAt: expiresAt,
        lastSyncedAt: new Date(),
        status: 'active',
        updatedAt: new Date(),
      })
      .where(eq(connectedAccounts.id, accountId));
    return { expiresAt };
  } catch (err) {
    // Meta returns 400 if the token has been revoked or fully expired.
    logger.warn({ err, accountId }, 'Token refresh failed; marking needs_reauth');
    await db
      .update(connectedAccounts)
      .set({ status: 'needs_reauth', updatedAt: new Date() })
      .where(eq(connectedAccounts.id, accountId));
    throw new OAuthError('refresh_failed', 'Token cannot be refreshed; reconnect', 400);
  }
}

/** Periodic job: refresh tokens that are about to expire. */
export async function refreshExpiringTokens(): Promise<{ refreshed: number; failed: number }> {
  const soon = new Date(Date.now() + 7 * 24 * 60 * 60_000); // < 7 days
  const expiring = await db
    .select()
    .from(connectedAccounts)
    .where(eq(connectedAccounts.status, 'active'));

  let refreshed = 0;
  let failed = 0;
  for (const acc of expiring) {
    if (acc.tokenExpiresAt > soon) continue;
    try {
      await refreshAccountToken(acc.id);
      refreshed++;
    } catch (err) {
      failed++;
    }
  }
  if (refreshed || failed) {
    logger.info({ refreshed, failed }, 'Token refresh job done');
  }
  return { refreshed, failed };
}

/** Garbage-collect expired state tokens. */
export async function purgeExpiredStates(): Promise<number> {
  const r = await db.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date()));
  return r.rowCount ?? 0;
}

export async function listAccountsForUser(userId: string) {
  const rows = await db
    .select()
    .from(connectedAccounts)
    .where(eq(connectedAccounts.ownerUserId, userId));
  return rows.map((r) => ({
    id: r.id,
    platform: r.platform,
    handle: r.handle,
    displayName: r.displayName,
    avatarUrl: r.avatarUrl,
    status: r.status,
    tokenExpiresAt: r.tokenExpiresAt,
    lastSyncedAt: r.lastSyncedAt,
    createdAt: r.createdAt,
    // Don't leak ciphertext, iv, tag
  }));
}

export async function disconnectAccount(userId: string, accountId: string): Promise<void> {
  const [acc] = await db
    .select()
    .from(connectedAccounts)
    .where(eq(connectedAccounts.id, accountId));
  if (!acc) throw new OAuthError('account_not_found', 'Account not found', 404);
  if (acc.ownerUserId !== userId) throw new OAuthError('forbidden', 'Not your account', 403);
  await db.delete(connectedAccounts).where(eq(connectedAccounts.id, accountId));
}
