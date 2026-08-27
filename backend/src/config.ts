import { z } from 'zod';
import { config as loadDotenv } from 'dotenv';

loadDotenv();

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  // Database
  DATABASE_URL: z.string().url(),

  // Redis
  REDIS_URL: z.string().url(),

  // CORS
  CORS_ORIGINS: z.string().default('http://localhost:5173'),

  // Cookies (used for refresh tokens)
  COOKIE_SECRET: z.string().min(32).default('change-me-this-is-only-for-dev-not-secure'),

  // Encryption (required in production)
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'Must be 64 hex chars (32 bytes)'),

  // JWT (RS256, PEM or base64url)
  JWT_PRIVATE_KEY: z.string().optional(),
  JWT_PUBLIC_KEY: z.string().optional(),

  // JWT keys as file paths (preferred for production-style deployments)
  JWT_PRIVATE_KEY_PATH: z.string().optional(),
  JWT_PUBLIC_KEY_PATH: z.string().optional(),

  // Meta / Instagram (Phase 2)
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  META_REDIRECT_URI: z.string().url().optional(),
  META_OAUTH_SCOPES: z.string().default('instagram_business_basic,instagram_business_manage_media,instagram_business_manage_comments,instagram_business_manage_insights'),
  META_GRAPH_VERSION: z.string().default('v22.0'),
});

export type Config = z.infer<typeof ConfigSchema>;

function loadConfig(): Config {
  const result = ConfigSchema.safeParse(process.env);
  if (!result.success) {
    // eslint-disable-next-line no-console
    console.error('❌ Invalid environment configuration:');
    // eslint-disable-next-line no-console
    console.error(JSON.stringify(result.error.format(), null, 2));
    process.exit(1);
  }
  return result.data;
}

export const config = loadConfig();

export const corsOrigins = config.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
