/**
 * OAuth routes for Instagram.
 *
 *   GET /api/v1/oauth/instagram/start
 *     Auth: required
 *     Returns: { url, state }
 *     The frontend opens `url` in a popup or redirects the browser.
 *
 *   GET /api/v1/oauth/instagram/callback
 *     Auth: required (the user is the one who started the flow)
 *     Query: ?code=...&state=...
 *     Returns: { accountId, handle } on success; error on failure.
 *     Frontend-friendly: returns JSON, not a redirect, so the popup
 *     can read it via postMessage and close itself.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { startInstagramOAuth, completeInstagramOAuth, OAuthError } from '../services/oauthService.js';
import { setTimeout as wait } from 'node:timers/promises';

export default async function oauthRoutes(app: FastifyInstance) {
  app.get('/instagram/start', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const { url, state } = await startInstagramOAuth(req.user.sub);
      return reply.send({ url, state });
    } catch (err) {
      if (err instanceof OAuthError) {
        return reply.code(err.status).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  // We accept the callback as GET (Meta redirects with a 302) but
  // many SPAs handle it as a separate route. Either way the response
  // is JSON that the popup can read.
  const CallbackQuerySchema = z.object({
    code: z.string().min(10).max(1024),
    state: z.string().min(32).max(256),
    error: z.string().optional(),
    error_reason: z.string().optional(),
    error_description: z.string().optional(),
  });

  app.get<{ Querystring: z.infer<typeof CallbackQuerySchema> }>(
    '/instagram/callback',
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
      const parsed = CallbackQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'invalid_callback',
          message: 'Missing or malformed query params',
        });
      }
      const { code, state, error, error_description } = parsed.data;
      if (error) {
        return reply.code(400).send({
          error: 'oauth_denied',
          message: error_description ?? error,
        });
      }
      try {
        // Tiny delay to make sure the state row is committed from the start
        // request (the start inserts and the callback reads; in a single
        // PG instance with synchronous commits, this is fine, but for
        // multi-leader or read-replica setups, this buys us a moment).
        await wait(50);
        const result = await completeInstagramOAuth(req.user.sub, state, code);
        return reply.send(result);
      } catch (err) {
        if (err instanceof OAuthError) {
          return reply.code(err.status).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );
}
