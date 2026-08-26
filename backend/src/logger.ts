import pino from 'pino';
import { config } from './config.js';

/**
 * Structured logger with secret redaction.
 *
 * IMPORTANT: extend `redactPaths` whenever we add new sensitive fields
 * (tokens, passwords, API keys, etc.). All logs go through this; never
 * use `console.log` for app events.
 */
const redactPaths = [
  '*.password',
  '*.token',
  '*.access_token',
  '*.refresh_token',
  '*.secret',
  '*.apiKey',
  '*.api_key',
  '*.authorization',
  '*.cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

const transport =
  config.NODE_ENV === 'development'
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:HH:MM:ss.l',
          ignore: 'pid,hostname',
        },
      }
    : undefined;

export const logger = pino({
  level: config.LOG_LEVEL,
  redact: { paths: redactPaths, censor: '[REDACTED]' },
  base: { service: 'backend' },
  transport,
});
