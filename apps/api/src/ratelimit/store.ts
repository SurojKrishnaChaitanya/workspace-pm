import { MemoryStore } from 'express-rate-limit';
import type { ClientRateLimitInfo, Options, Store } from 'express-rate-limit';
import type { Redis } from 'ioredis';
import type { Logger } from '../lib/logger.js';

// Both scripts run inside Redis as one step, so counting cannot be torn by a crash or a race.
// A key that somehow has no expiry (PTTL -1) is repaired instead of counting forever.
const INCREMENT = `
local ttl = redis.call('PTTL', KEYS[1])
if ttl <= 0 then
  redis.call('SET', KEYS[1], 1, 'PX', ARGV[1])
  return {1, tonumber(ARGV[1])}
end
local hits = redis.call('INCR', KEYS[1])
return {hits, ttl}
`;

const DECREMENT = `
local hits = tonumber(redis.call('GET', KEYS[1]))
if hits and hits > 0 then redis.call('DECR', KEYS[1]) end
return 1
`;

interface RateLimitCommands {
  rlIncrement(key: string, windowMs: number): Promise<[number, number]>;
  rlDecrement(key: string): Promise<number>;
}

/** An express-rate-limit store that keeps the counts in Redis, shared by every server. */
export function createRedisStore(redis: Redis, prefix: string): Store {
  // ioredis sends the script by its hash and falls back to the full text when Redis has not seen it
  if (!('rlIncrement' in redis)) {
    redis.defineCommand('rlIncrement', { numberOfKeys: 1, lua: INCREMENT });
    redis.defineCommand('rlDecrement', { numberOfKeys: 1, lua: DECREMENT });
  }
  const commands = redis as unknown as RateLimitCommands;
  let windowMs = 60_000;
  const keyOf = (key: string) => `${prefix}${key}`;

  return {
    prefix,
    localKeys: false,
    init(options: Options) {
      windowMs = options.windowMs;
    },
    async increment(key): Promise<ClientRateLimitInfo> {
      const [totalHits, ttl] = await commands.rlIncrement(keyOf(key), windowMs);
      return { totalHits, resetTime: new Date(Date.now() + ttl) };
    },
    async decrement(key) {
      await commands.rlDecrement(keyOf(key));
    },
    async resetKey(key) {
      await redis.del(keyOf(key));
    },
    async get(key) {
      const [hits, ttl] = await redis
        .multi()
        .get(keyOf(key))
        .pttl(keyOf(key))
        .exec()
        .then((results) => (results ?? []).map(([, value]) => value) as [string | null, number]);
      if (hits === null) return undefined;
      return { totalHits: Number(hits), resetTime: new Date(Date.now() + Math.max(ttl, 0)) };
    },
  };
}

/**
 * Uses `primary` (Redis) and, whenever it fails, `fallback` (this server's memory), so the
 * limits keep protecting the API during a Redis outage instead of either failing every request
 * or switching protection off. When Redis returns, counting moves back to it by itself.
 */
export function createResilientStore(
  primary: Store,
  fallback: Store,
  logger: Pick<Logger, 'warn'>,
): Store {
  let lastWarning = 0;
  const reportFailure = (err: unknown) => {
    if (Date.now() - lastWarning < 60_000) return;
    lastWarning = Date.now();
    logger.warn(
      { error: err instanceof Error ? err.message : 'unknown' },
      'Shared rate limit store failed; using server memory for now',
    );
  };

  return {
    prefix: primary.prefix,
    localKeys: false,
    init(options) {
      primary.init?.(options);
      fallback.init?.(options);
    },
    async increment(key) {
      try {
        return await primary.increment(key);
      } catch (err) {
        reportFailure(err);
        return fallback.increment(key);
      }
    },
    async decrement(key) {
      try {
        await primary.decrement(key);
      } catch (err) {
        reportFailure(err);
        await fallback.decrement(key);
      }
    },
    async resetKey(key) {
      await Promise.allSettled([primary.resetKey(key), fallback.resetKey(key)]);
    },
    async get(key) {
      try {
        return await primary.get?.(key);
      } catch (err) {
        reportFailure(err);
        return fallback.get?.(key);
      }
    },
  };
}

/** The store for one limiter: shared through Redis when there is a Redis, otherwise in memory. */
export function createRateLimitStore(options: {
  name: string;
  redis?: Redis;
  /** Start of every key in Redis. Tests use a private one so they only ever touch their own keys. */
  keyPrefix?: string;
  logger: Pick<Logger, 'warn'>;
}): Store {
  if (!options.redis) return new MemoryStore();
  return createResilientStore(
    createRedisStore(options.redis, `${options.keyPrefix ?? 'taskhive:rl:'}${options.name}:`),
    new MemoryStore(),
    options.logger,
  );
}
