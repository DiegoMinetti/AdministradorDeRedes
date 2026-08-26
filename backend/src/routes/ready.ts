import type { FastifyInstance } from 'fastify';
import { pool } from '../db/client.js';
import { redis } from '../db/redis.js';

export default async function readyRoutes(app: FastifyInstance) {
  /**
   * Readiness probe. Checks that all required dependencies are reachable.
   * Returns 200 if everything is up, 503 if any dependency is down.
   *
   * Used by Docker Compose healthchecks and reverse-proxy upstream checks.
   */
  app.get('/ready', async (_req, reply) => {
    const checks: Record<string, { ok: boolean; error?: string }> = {};

    // Postgres
    try {
      const result = await pool.query('SELECT 1 AS ok');
      checks.postgres = { ok: result.rows[0]?.ok === 1 };
    } catch (err) {
      checks.postgres = { ok: false, error: (err as Error).message };
    }

    // Redis
    try {
      const pong = await redis.ping();
      checks.redis = { ok: pong === 'PONG' };
    } catch (err) {
      checks.redis = { ok: false, error: (err as Error).message };
    }

    const allOk = Object.values(checks).every((c) => c.ok);

    return reply.code(allOk ? 200 : 503).send({
      status: allOk ? 'ready' : 'not_ready',
      checks,
      timestamp: new Date().toISOString(),
    });
  });
}
