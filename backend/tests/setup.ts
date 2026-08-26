/**
 * Vitest setup. Set required env vars BEFORE any module that loads config.ts
 * is imported. config.ts validates with Zod at module load, so without
 * DATABASE_URL / REDIS_URL the import crashes.
 */
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'fatal';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://test:test@127.0.0.1:5432/test';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
process.env.CORS_ORIGINS = process.env.CORS_ORIGINS ?? 'http://localhost:5173';
process.env.PORT = process.env.PORT ?? '3000';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY ?? '0'.repeat(64);
process.env.JWT_PRIVATE_KEY = process.env.JWT_PRIVATE_KEY ?? 'x'.repeat(200);
process.env.JWT_PUBLIC_KEY = process.env.JWT_PUBLIC_KEY ?? 'y'.repeat(200);
