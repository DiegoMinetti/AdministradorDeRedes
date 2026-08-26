import fp from 'fastify-plugin';
import cors from '@fastify/cors';
import { corsOrigins } from '../config.js';

export default fp(async (app) => {
  await app.register(cors, {
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  });
});
