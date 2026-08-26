/**
 * Migration runner. Invoked by `npm run db:migrate` and by the entrypoint
 * before the HTTP server starts accepting traffic.
 */
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from './client.js';
import { logger } from '../logger.js';

async function main() {
  logger.info('Running database migrations…');
  try {
    await migrate(db, { migrationsFolder: './drizzle' });
    logger.info('Migrations complete');
  } catch (err) {
    logger.fatal({ err }, 'Migration failed');
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
