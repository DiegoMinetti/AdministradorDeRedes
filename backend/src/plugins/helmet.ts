import fp from 'fastify-plugin';
import helmet from '@fastify/helmet';

export default fp(async (app) => {
  await app.register(helmet, {
    // Backend serves an API; the frontend is a separate origin.
    // CSP and COEP/COOP defaults are fine for JSON-only responses.
    contentSecurityPolicy: false,
  });
});
