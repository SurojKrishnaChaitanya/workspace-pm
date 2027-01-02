import { MemoryStore } from 'express-rate-limit';
import type { Store } from 'express-rate-limit';
import { describe, expect, it, vi } from 'vitest';
import { createResilientStore } from './store.js';

const options = { windowMs: 60_000, limit: 5 } as never;

/** A store that works until told to break, standing in for Redis. */
function flakyStore() {
  const inner = new MemoryStore();
  let broken = false;
  const guard = <T>(work: () => Promise<T>) =>
    broken ? Promise.reject(new Error('connection lost')) : work();
  const store: Store = {
    prefix: 'p:',
    init: (o) => inner.init(o),
    increment: (key) => guard(() => inner.increment(key)),
    decrement: (key) => guard(() => inner.decrement(key)),
    resetKey: (key) => guard(() => inner.resetKey(key)),
    get: (key) => guard(() => inner.get(key)),
  };
  return { store, setBroken: (value: boolean) => (broken = value) };
}

function setup() {
  const primary = flakyStore();
  const logger = { warn: vi.fn() };
  const store = createResilientStore(primary.store, new MemoryStore(), logger);
  store.init?.(options);
  return { store, primary, logger };
}

describe('the resilient rate limit store', () => {
  it('counts in the primary store while it works', async () => {
    const { store } = setup();
    expect((await store.increment('a')).totalHits).toBe(1);
    expect((await store.increment('a')).totalHits).toBe(2);
  });

  it('keeps counting in memory while the primary store is down, instead of failing', async () => {
    const { store, primary, logger } = setup();
    primary.setBroken(true);

    expect((await store.increment('a')).totalHits).toBe(1);
    expect((await store.increment('a')).totalHits).toBe(2);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('warns about an outage once, not on every request', async () => {
    const { store, primary, logger } = setup();
    primary.setBroken(true);
    for (let i = 0; i < 20; i++) await store.increment('a');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('goes back to the primary store when it recovers', async () => {
    const { store, primary } = setup();
    expect((await store.increment('a')).totalHits).toBe(1);

    primary.setBroken(true);
    await store.increment('a');

    primary.setBroken(false);
    // The primary still remembers its own count from before the outage
    expect((await store.increment('a')).totalHits).toBe(2);
  });

  it('forgets a key in both places, even when the primary store is down', async () => {
    const { store, primary } = setup();
    primary.setBroken(true);
    await store.increment('a');
    await store.increment('a');

    await store.resetKey('a');
    expect((await store.increment('a')).totalHits).toBe(1);
  });

  it('never throws because of the primary store', async () => {
    const { store, primary } = setup();
    primary.setBroken(true);
    await expect(store.increment('a')).resolves.toBeDefined();
    await expect(store.decrement('a')).resolves.toBeUndefined();
    await expect(store.resetKey('a')).resolves.toBeUndefined();
    await expect(Promise.resolve(store.get?.('a'))).resolves.not.toBeInstanceOf(Error);
  });
});
