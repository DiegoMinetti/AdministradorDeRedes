/**
 * Auth plugins:
 *  - `requireAuth` extracts and validates the access token from the
 *    Authorization header (or, optionally, a cookie), populates
 *    `request.user` with the decoded claims.
 *  - `requirePermission(scope)` checks that the authenticated user has
 *    the given permission scope. Must be registered AFTER `requireAuth`
 *    in the route.
 */
import fp from 'fastify-plugin';
import type { FastifyRequest, FastifyReply, preHandlerHookHandler } from 'fastify';
import { verifyAccessToken, type AccessTokenClaims } from '../lib/jwt.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: AccessTokenClaims;
  }
}

export const requireAuth = fp(async (app) => {
  app.decorateRequest('user', undefined);

  app.addHook('preHandler', async (req, reply) => {
    // Skip auth for routes that opt out via config.skipAuth
    if ((req.routeOptions.config as { skipAuth?: boolean })?.skipAuth) {
      return;
    }

    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'unauthorized', message: 'Missing bearer token' });
    }
    const token = auth.slice('Bearer '.length).trim();
    try {
      const claims = await verifyAccessToken(token);
      req.user = claims;
    } catch (err) {
      req.log.debug({ err }, 'Token verification failed');
      return reply.code(401).send({ error: 'unauthorized', message: 'Invalid or expired token' });
    }
  });
});

/** Factory for permission check preHandler. */
export function requirePermission(scope: string): preHandlerHookHandler {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) {
      return reply.code(401).send({ error: 'unauthorized', message: 'Authentication required' });
    }
    if (!req.user.perms.includes(scope)) {
      return reply.code(403).send({
        error: 'forbidden',
        message: `Missing required permission: ${scope}`,
      });
    }
  };
}
