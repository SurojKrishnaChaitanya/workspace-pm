import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRedisClient, waitForRedis } from '../ratelimit/redis.js';
import { createRedisBus } from './redis-bus.js';
import type { RealtimeBus } from './bus.js';

/**
 * The Redis bus against a real Redis: two buses on one channel act like two API servers.
 * Skipped unless TEST_REDIS_URL is set. Each run uses a private channel name.
 */
const url = process.env.TEST_REDIS_URL;
const logger = { warn: vi.fn(), info: vi.fn() };

const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!url)('Redis bus (real Redis)', () => {
  const channel = `test:${randomUUID()}:realtime`;
  let publisher: Redis;
  const buses: RealtimeBus[] = [];

  const makeBus = async (chan = channel) => {
    const bus = createRedisBus({
      publisher,
      url: url as string,
      logger: logger as never,
      channel: chan,
    });
    buses.push(bus);
    await settle(200); // let the subscription reach Redis
    return bus;
  };

  beforeAll(async () => {
    publisher = createRedisClient(url as string, logger as never);
    expect(await waitForRedis(publisher)).toBe(true);
  });
  afterAll(async () => {
    await Promise.all(buses.map((b) => b.close()));
    await publisher.quit();
  });

  it('a change on one server reaches the browsers of the other, once', async () => {
    const [a, b] = [await makeBus(), await makeBus()];
    const onA = vi.fn();
    const onB = vi.fn();
    a.subscribe('w1', onA);
    b.subscribe('w1', onB);

    a.publish('w1', { resource: 'tasks', projectId: 'p1' });
    await settle();

    expect(onA).toHaveBeenCalledTimes(1); // locally, and its own message coming back is ignored
    expect(onB).toHaveBeenCalledTimes(1);
    expect(onB).toHaveBeenCalledWith({ resource: 'tasks', projectId: 'p1' });
  });

  it('keeps workspaces apart across servers', async () => {
    const [a, b] = [await makeBus(), await makeBus()];
    const other = vi.fn();
    b.subscribe('w2', other);
    a.publish('w1', { resource: 'labels' });
    await settle();
    expect(other).not.toHaveBeenCalled();
  });

  it('keeps separate channels apart', async () => {
    const a = await makeBus();
    const elsewhere = await makeBus(`test:${randomUUID()}:other`);
    const listener = vi.fn();
    elsewhere.subscribe('w1', listener);
    a.publish('w1', { resource: 'labels' });
    await settle();
    expect(listener).not.toHaveBeenCalled();
  });

  it('ignores damaged messages and messages with content it does not know', async () => {
    const b = await makeBus();
    const listener = vi.fn();
    b.subscribe('w1', listener);

    await publisher.publish(channel, 'not json');
    await publisher.publish(
      channel,
      JSON.stringify({ origin: 'x', workspaceId: 'w1', change: { resource: 'secrets' } }),
    );
    await publisher.publish(channel, JSON.stringify({ hello: 'world' }));
    await publisher.publish(
      channel,
      JSON.stringify({
        origin: 'x',
        workspaceId: 'w1',
        change: { resource: 'tasks', title: 'leak' },
      }),
    );
    await settle();

    // Only the valid one arrives, and the extra field is stripped
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ resource: 'tasks' });
  });
});

describe('Redis bus when Redis is not there', () => {
  it('still delivers on this server and never throws', async () => {
    const failing = { publish: vi.fn().mockRejectedValue(new Error('Redis is down')) };
    const bus = createRedisBus({
      publisher: failing,
      url: 'redis://127.0.0.1:1', // nothing listens here
      logger: logger as never,
      channel: 'test:nowhere',
    });
    const listener = vi.fn();
    bus.subscribe('w1', listener);

    expect(() => bus.publish('w1', { resource: 'tasks' })).not.toThrow();
    await settle(50);

    expect(listener).toHaveBeenCalledWith({ resource: 'tasks' });
    expect(failing.publish).toHaveBeenCalledTimes(1);
    await bus.close();
  });
});
