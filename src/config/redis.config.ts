import { registerAs } from '@nestjs/config';

/**
 * Redis connection configuration for BullMQ background job queues.
 * Reads host, port, and optional password from environment variables.
 */
export const redisConfig = registerAs('redis', () => ({
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number.parseInt(process.env.REDIS_PORT ?? '6379', 10),
  password: process.env.REDIS_PASSWORD || undefined,
}));
