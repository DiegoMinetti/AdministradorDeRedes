import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import cookie from '@fastify/cookie';
import { config } from './config.js';
import { logger } from './logger.js';
import corsPlugin from './plugins/cors.js';
import helmetPlugin from './plugins/helmet.js';
import errorHandler from './plugins/errorHandler.js';
import { requireAuth } from './plugins/auth.js';
import healthRoutes from './routes/health.js';
import readyRoutes from './routes/ready.js';
import authRoutes from './routes/auth/index.js';
import oauthRoutes from './routes/oauth.js';
import accountRoutes from './routes/accounts.js';
import { pool } from './db/client.js';
import { redis } from './db/redis.js';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db } from './db/client.js';

async function buildApp() {
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: true,
    disableRequestLogging: false,
    bodyLimit: 10 * 1024 * 1024,
  });

  // Plugins (global)
  await app.register(sensible);
  await app.register(corsPlugin);
  await app.register(helmetPlugin);
  await app.register(cookie, { secret: config.COOKIE_SECRET });
  await app.register(errorHandler);

  // Public routes (no auth)
  await app.register(healthRoutes);
  await app.register(readyRoutes);

  // API v1 — auth is scoped here, so /health and /ready stay public.
  await app.register(
    async (instance) => {
      // Apply requireAuth within this scope only.
      await instance.register(requireAuth);

      // Auth routes. Routes inside are defined as `/auth/login`, etc.,
      // so the final path is `/api/v1/auth/login`. Public auth endpoints
      // (login, login/mfa, refresh, logout) opt out via inline
      // `config.skipAuth: true` in the route file.
      await instance.register(authRoutes);

      // Phase 2: OAuth (Instagram + future platforms) and account CRUD.
      await instance.register(oauthRoutes, { prefix: '/oauth' });
      await instance.register(accountRoutes, { prefix: '/accounts' });
    },
    { prefix: '/api/v1' },
  );

  // Root
  app.get('/', async () => ({
    name: 'Administrador de Redes API',
    version: '0.1.0',
    docs: '/api/v1',
  }));

  return app;
}

async function main() {
  logger.info({ env: config.NODE_ENV, port: config.PORT }, 'Starting backend');

  try {
    await migrate(db, { migrationsFolder: './drizzle' });
    logger.info('Migrations applied');
  } catch (err) {
    logger.fatal({ err }, 'Failed to run migrations at boot');
    process.exit(1);
  }

  const app = await buildApp();

  try {
    const address = await app.listen({ port: config.PORT, host: config.HOST });
    logger.info({ address }, 'Backend listening');
  } catch (err) {
    logger.fatal({ err }, 'Failed to bind to port');
    process.exit(1);
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    try {
      await app.close();
      await pool.end();
      redis.disconnect();
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main();
