import type { FastifyInstance } from 'fastify';

export default async function healthRoutes(app: FastifyInstance) {
  /**
   * Liveness probe. Should never depend on external services — it answers
   * "is the process alive?". Use this for Kubernetes liveness or Docker
   * HEALTHCHECK.
   */
  app.get('/health', async () => ({
    status: 'ok',
    service: 'backend',
    timestamp: new Date().toISOString(),
  }));
}
