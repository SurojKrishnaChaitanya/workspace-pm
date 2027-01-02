import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestClient, createTestAuth } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { createRedisClient, waitForRedis } from './redis.js';

/**
 * Two apps with one Redis behave like two servers behind a load balancer.
 * Skipped unless TEST_REDIS_URL is set. Keys use a private prefix and only those are deleted.
 */
const url = process.env.TEST_REDIS_URL;
const logger = { warn: vi.fn(), info: vi.fn() } as never;

describe.skipIf(!url)('rate limits shared between servers (real Redis)', () => {
  const prefix = `test:${randomUUID()}:`;
  let redis: Redis;
  const servers: TestServer[] = [];

  beforeAll(async () => {
    redis = createRedisClient(url as string, logger);
    expect(await waitForRedis(redis)).toBe(true);
  });

  afterAll(async () => {
    await Promise.all(servers.map((s) => s.close()));
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  /** Two servers that count in the same Redis, under one private key prefix. */
  async function twoServers(settings: Parameters<typeof createTestAuth>[0]) {
    const shared = `${prefix}${randomUUID()}:`;
    const build = async () => {
      const auth = createTestAuth({ ...settings, redis, redisKeyPrefix: shared });
      const server = await startTestServer(auth.app);
      servers.push(server);
      return new TestClient(server.url);
    };
    return [await build(), await build()] as const;
  }

  it('counts failed logins across both servers', async () => {
    const [a, b] = await twoServers({
      rateLimits: { loginFailures: { windowMs: 60_000, limit: 3 } },
    });
    const attempt = (who: TestClient) =>
      who.post('/api/auth/login', { email: 'ada@example.com', password: 'wrong' });

    expect((await attempt(a)).status).toBe(401);
    expect((await attempt(b)).status).toBe(401);
    expect((await attempt(a)).status).toBe(401);
    // Server B never saw 2 of those attempts, yet it knows the allowance is gone
    expect((await attempt(b)).status).toBe(429);
    expect((await attempt(a)).status).toBe(429);
  });

  it('counts the per-IP limit across both servers', async () => {
    const [a, b] = await twoServers({ rateLimits: { api: { windowMs: 60_000, limit: 4 } } });
    expect((await a.get('/api/auth/me')).status).toBe(401);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    expect((await a.get('/api/auth/me')).status).toBe(401);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    expect((await a.get('/api/auth/me')).status).toBe(429);
  });

  it('keeps separate limits apart: the login allowance is not the IP allowance', async () => {
    const [a] = await twoServers({
      rateLimits: {
        loginFailures: { windowMs: 60_000, limit: 1 },
        api: { windowMs: 60_000, limit: 100 },
      },
    });
    await a.post('/api/auth/login', { email: 'x@example.com', password: 'wrong' });
    expect(
      (await a.post('/api/auth/login', { email: 'x@example.com', password: 'wrong' })).status,
    ).toBe(429);
    expect((await a.get('/api/auth/me')).status).toBe(401);
  });
});
