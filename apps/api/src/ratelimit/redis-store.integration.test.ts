import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRedisClient, waitForRedis } from './redis.js';
import { createRateLimitStore, createRedisStore } from './store.js';

/**
 * The real Redis store against a real Redis. Skipped unless TEST_REDIS_URL is set.
 * Every key made here starts with a private random prefix, and only those keys are deleted
 * afterwards: the tests never flush or touch anything else in that Redis.
 */
const url = process.env.TEST_REDIS_URL;
const logger = { warn: vi.fn(), info: vi.fn() } as never;

describe.skipIf(!url)('Redis rate limit store (real Redis)', () => {
  const runId = `test:${randomUUID()}:`;
  let redis: Redis;
  const options = (windowMs: number) => ({ windowMs, limit: 10 }) as never;

  beforeAll(async () => {
    redis = createRedisClient(url as string, logger);
    expect(await waitForRedis(redis)).toBe(true);
  });

  afterAll(async () => {
    const keys = await redis.keys(`${runId}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  const makeStore = (name: string, windowMs = 60_000) => {
    const store = createRedisStore(redis, `${runId}${name}:`);
    store.init?.(options(windowMs));
    return store;
  };

  it('counts hits and reports when the window ends', async () => {
    const store = makeStore('count');
    const first = await store.increment('ip-1');
    const second = await store.increment('ip-1');

    expect(first.totalHits).toBe(1);
    expect(second.totalHits).toBe(2);
    const msLeft = (second.resetTime?.getTime() ?? 0) - Date.now();
    expect(msLeft).toBeGreaterThan(50_000);
    expect(msLeft).toBeLessThanOrEqual(60_000);
  });

  it('keeps separate counts per key and per limiter name', async () => {
    const a = makeStore('sep-a');
    const b = makeStore('sep-b');
    await a.increment('x');
    await a.increment('x');

    expect((await a.increment('y')).totalHits).toBe(1);
    expect((await b.increment('x')).totalHits).toBe(1);
  });

  it('starts counting again once the window has passed', async () => {
    const store = makeStore('expiry', 300);
    await store.increment('k');
    await store.increment('k');

    await new Promise((resolve) => setTimeout(resolve, 450));
    expect((await store.increment('k')).totalHits).toBe(1);
  });

  it('counts every hit when many arrive at once', async () => {
    const store = makeStore('parallel');
    const results = await Promise.all(Array.from({ length: 50 }, () => store.increment('k')));

    const counts = results.map((r) => r.totalHits).sort((x, y) => x - y);
    expect(counts).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it('takes a hit back, and never goes below zero', async () => {
    const store = makeStore('decrement');
    await store.increment('k');
    await store.increment('k');
    await store.decrement('k');
    expect((await store.increment('k')).totalHits).toBe(2);

    await store.decrement('nobody');
    expect((await store.increment('nobody')).totalHits).toBe(1);
  });

  it('forgets a key on reset', async () => {
    const store = makeStore('reset');
    await store.increment('k');
    await store.increment('k');
    await store.resetKey('k');
    expect((await store.increment('k')).totalHits).toBe(1);
  });

  it('reads a count without changing it', async () => {
    const store = makeStore('get');
    expect(await store.get?.('k')).toBeUndefined();
    await store.increment('k');
    await store.increment('k');
    expect((await store.get?.('k'))?.totalHits).toBe(2);
    expect((await store.get?.('k'))?.totalHits).toBe(2);
  });

  it('repairs a counter that lost its expiry, instead of limiting for ever', async () => {
    const store = makeStore('repair');
    await redis.set(`${runId}repair:k`, '99'); // no expiry, as after a crash in a naive implementation
    expect(await redis.pttl(`${runId}repair:k`)).toBe(-1);

    expect((await store.increment('k')).totalHits).toBe(1);
    expect(await redis.pttl(`${runId}repair:k`)).toBeGreaterThan(0);
  });

  it('shares counts between two connections, like two servers would', async () => {
    const other = createRedisClient(url as string, logger);
    try {
      expect(await waitForRedis(other)).toBe(true);
      const serverA = makeStore('shared');
      const serverB = createRedisStore(other, `${runId}shared:`);
      serverB.init?.(options(60_000));

      await serverA.increment('k');
      await serverA.increment('k');
      expect((await serverB.increment('k')).totalHits).toBe(3);
    } finally {
      await other.quit();
    }
  });
});

describe('when Redis cannot be reached', () => {
  it('limits from server memory, and does not make requests wait', async () => {
    // Nothing listens on port 1
    const dead = new Redis('redis://127.0.0.1:1', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      retryStrategy: () => 5000,
      lazyConnect: true,
    });
    dead.on('error', () => undefined);
    const warn = vi.fn();
    const store = createRateLimitStore({ name: 'down', redis: dead, logger: { warn } });
    store.init?.({ windowMs: 60_000, limit: 5 } as never);

    const started = Date.now();
    const first = await store.increment('k');
    const second = await store.increment('k');

    expect([first.totalHits, second.totalHits]).toEqual([1, 2]);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(warn).toHaveBeenCalled();
    dead.disconnect();
  });
});
