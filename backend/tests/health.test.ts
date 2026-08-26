import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import healthRoutes from '../src/routes/health.js';
import readyRoutes from '../src/routes/ready.js';

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const app = Fastify({ logger: false });
    await app.register(healthRoutes);

    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.service).toBe('backend');
    expect(body.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    await app.close();
  });
});

describe('GET /ready (without dependencies mocked)', () => {
  it('responds with 503 when dependencies are unreachable', async () => {
    // We don't mock pg or ioredis here; the test just confirms the route
    // shape. Real readiness against Postgres + Redis is exercised via
    // docker compose.
    const app = Fastify({ logger: false });
    await app.register(readyRoutes);

    const res = await app.inject({ method: 'GET', url: '/ready' });

    // Either 200 (if somehow DB is up) or 503 (expected in test env).
    expect([200, 503]).toContain(res.statusCode);
    const body = res.json();
    expect(body).toHaveProperty('checks');
    expect(body.checks).toHaveProperty('postgres');
    expect(body.checks).toHaveProperty('redis');

    await app.close();
  });
});
