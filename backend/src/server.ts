import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import { config } from './config.js';
import { logger } from './logger.js';
import corsPlugin from './plugins/cors.js';
import helmetPlugin from './plugins/helmet.js';
import errorHandler from './plugins/errorHandler.js';
import healthRoutes from './routes/health.js';
import readyRoutes from './routes/ready.js';
import { pool } from './db/client.js';
import { redis } from './db/redis.js';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db } from './db/client.js';

async function buildApp() {
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: true,
    disableRequestLogging: false,
    bodyLimit: 10 * 1024 * 1024, // 10 MB — protects against accidental huge payloads
  });

  // Plugins
  await app.register(sensible);
  await app.register(corsPlugin);
  await app.register(helmetPlugin);
  await app.register(errorHandler);

  // Routes
  await app.register(healthRoutes);
  await app.register(readyRoutes);

  // Root
  app.get('/', async () => ({
    name: 'Administrador de Redes API',
    version: '0.0.0',
    docs: '/api/v1',
  }));

  return app;
}

async function main() {
  logger.info({ env: config.NODE_ENV, port: config.PORT }, 'Starting backend');

  // Run migrations before binding to the port. Migrations are idempotent
  // and fast, so doing them synchronously at boot is fine for a small
  // self-hosted deployment. For larger setups, switch to a dedicated
  // migration job.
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
