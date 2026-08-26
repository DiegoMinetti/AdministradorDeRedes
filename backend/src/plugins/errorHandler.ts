import fp from 'fastify-plugin';
import { ZodError } from 'zod';

export default fp(async (app) => {
  app.setErrorHandler((err, req, reply) => {
    // Validation errors → 400
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'validation_error',
        message: 'Request payload failed validation',
        details: err.flatten(),
      });
    }

    const e = err as Error & { statusCode?: number; code?: string; validation?: unknown };

    // Fastify validation errors (e.g. JSON parse)
    if (e.validation) {
      return reply.code(400).send({
        error: 'validation_error',
        message: e.message,
      });
    }

    // Default → 500, with full detail only in dev
    const statusCode = e.statusCode ?? 500;
    req.log.error({ err }, 'Unhandled error');

    return reply.code(statusCode).send({
      error: statusCode >= 500 ? 'internal_error' : e.code ?? 'request_error',
      message: statusCode >= 500 ? 'Internal server error' : e.message,
    });
  });

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({
      error: 'not_found',
      message: `Route ${req.method} ${req.url} not found`,
    });
  });
});
