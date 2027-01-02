import { Redis } from 'ioredis';
import type { Logger } from '../lib/logger.js';

/**
 * Connects to Redis for rate limiting. Built so that a slow or broken Redis can never make the
 * API slow or broken: commands fail at once while it is unreachable (no waiting queue), and a
 * command that hangs is cut off after one second. The rate limiters then use their own memory.
 */
export function createRedisClient(url: string, logger: Logger): Redis {
  const client = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 1000,
    connectTimeout: 5000,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5000),
  });

  // ioredis reports every failed reconnect attempt; say it once in a while, not every time
  let lastWarning = 0;
  client.on('error', (err: Error) => {
    if (Date.now() - lastWarning < 30_000) return;
    lastWarning = Date.now();
    logger.warn({ error: err.message }, 'Redis is unreachable; rate limits use server memory');
  });
  client.on('ready', () => logger.info('Redis connected'));

  return client;
}

/**
 * Waits until the connection is ready (or the time is up), so the first requests after a start
 * are already counted in Redis. Returns false if Redis did not answer in time: the server then
 * starts anyway and the limiters use memory until Redis shows up.
 */
export function waitForRedis(client: Redis, timeoutMs = 3000): Promise<boolean> {
  if (client.status === 'ready') return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ready: boolean) => {
      clearTimeout(timer);
      client.off('ready', onReady);
      resolve(ready);
    };
    const onReady = () => done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    client.once('ready', onReady);
  });
}
