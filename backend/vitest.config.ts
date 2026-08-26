import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'fatal',
      PORT: '3000',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:5432/test',
      REDIS_URL: 'redis://127.0.0.1:6379',
      CORS_ORIGINS: 'http://localhost:5173',
      // 32-byte hex key (dummy for tests; crypto is not exercised here)
      ENCRYPTION_KEY: '0'.repeat(64),
      // Dummy JWT keys (long enough to pass the min(100) check; not used in tests)
      JWT_PRIVATE_KEY: 'x'.repeat(200),
      JWT_PUBLIC_KEY: 'y'.repeat(200),
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
    },
  },
});
