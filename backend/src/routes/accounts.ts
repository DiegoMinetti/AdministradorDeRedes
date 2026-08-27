/**
 * Account CRUD routes (read-only listing + disconnect + manual refresh).
 *
 *   GET    /api/v1/accounts              — list current user's connected accounts
 *   DELETE /api/v1/accounts/:id         — disconnect (removes the row)
 *   POST   /api/v1/accounts/:id/refresh — force-refresh the token
 *   GET    /api/v1/accounts/:id/media   — list media (Phase 3 placeholder; returns
 *                                          [] for now and is wired up in Phase 3)
 */
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { connectedAccounts } from '../db/schema.js';
import {
  listAccountsForUser,
  disconnectAccount,
  refreshAccountToken,
  OAuthError,
} from '../services/oauthService.js';
import { decrypt } from '../lib/crypto.js';
import { requirePermission } from '../plugins/auth.js';
import { listMedia as igListMedia } from '../adapters/instagramGraph.js';

export default async function accountRoutes(app: FastifyInstance) {
  app.get('/', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    const accounts = await listAccountsForUser(req.user.sub);
    return reply.send({ accounts });
  });

  app.get<{ Params: { id: string } }>('/:id', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    const [acc] = await db
      .select()
      .from(connectedAccounts)
      .where(eq(connectedAccounts.id, req.params.id));
    if (!acc) return reply.code(404).send({ error: 'not_found' });
    if (acc.ownerUserId !== req.user.sub) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    return reply.send({
      id: acc.id,
      platform: acc.platform,
      handle: acc.handle,
      displayName: acc.displayName,
      avatarUrl: acc.avatarUrl,
      status: acc.status,
      tokenExpiresAt: acc.tokenExpiresAt,
      lastSyncedAt: acc.lastSyncedAt,
      createdAt: acc.createdAt,
    });
  });

  app.delete<{ Params: { id: string } }>('/:id', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    try {
      await disconnectAccount(req.user.sub, req.params.id);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof OAuthError) {
        return reply.code(err.status).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post<{ Params: { id: string } }>('/:id/refresh', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const result = await refreshAccountToken(req.params.id);
      return reply.send(result);
    } catch (err) {
      if (err instanceof OAuthError) {
        return reply.code(err.status).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  // Phase 3 placeholder. Lists the most recent N media. Requires the
  // account:read permission. Returns [] if the token is expired (we
  // catch and downgrade to a friendly error).
  app.get<{ Params: { id: string }; Querystring: { limit?: string; after?: string } }>(
    '/:id/media',
    { preHandler: requirePermission('account:read') },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
      const [acc] = await db
        .select()
        .from(connectedAccounts)
        .where(eq(connectedAccounts.id, req.params.id));
      if (!acc) return reply.code(404).send({ error: 'not_found' });
      if (acc.ownerUserId !== req.user.sub) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (acc.status !== 'active') {
        return reply.code(409).send({
          error: 'account_not_active',
          message: `Account is ${acc.status}; reconnect`,
        });
      }

      const token = decrypt({
        ciphertext: acc.accessTokenCiphertext,
        iv: acc.accessTokenIv,
        tag: acc.accessTokenTag,
      });

      const limit = req.query.limit ? Math.min(parseInt(req.query.limit, 10), 100) : 25;
      try {
        const result = await igListMedia(acc.externalAccountId, token, {
          limit,
          after: req.query.after,
        });
        return reply.send(result);
      } catch (err) {
        return reply.code(502).send({
          error: 'upstream_error',
          message: err instanceof Error ? err.message : 'Meta call failed',
        });
      }
    },
  );
}
