import { describe, expect, it, vi } from 'vitest';
import { createMemoryBus } from './bus.js';

describe('memory bus', () => {
  it('delivers a change to everyone listening to that workspace, and only them', () => {
    const bus = createMemoryBus();
    const a1 = vi.fn();
    const a2 = vi.fn();
    const b = vi.fn();
    bus.subscribe('a', a1);
    bus.subscribe('a', a2);
    bus.subscribe('b', b);

    bus.publish('a', { resource: 'tasks' });

    expect(a1).toHaveBeenCalledWith({ resource: 'tasks' });
    expect(a2).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
  });

  it('stops delivering after unsubscribe, and unsubscribing twice is harmless', () => {
    const bus = createMemoryBus();
    const listener = vi.fn();
    const stop = bus.subscribe('a', listener);
    stop();
    stop();
    bus.publish('a', { resource: 'labels' });
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps going when one listener throws, and when one unsubscribes while being called', () => {
    const bus = createMemoryBus();
    const after = vi.fn();
    bus.subscribe('a', () => {
      throw new Error('boom');
    });
    const stop = bus.subscribe('a', () => stop());
    bus.subscribe('a', after);
    expect(() => bus.publish('a', { resource: 'projects' })).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('publishing to a workspace nobody watches does nothing', () => {
    expect(() => createMemoryBus().publish('nobody', { resource: 'all' })).not.toThrow();
  });

  it('stops everything when closed', async () => {
    const bus = createMemoryBus();
    const listener = vi.fn();
    bus.subscribe('a', listener);
    await bus.close();
    bus.publish('a', { resource: 'all' });
    expect(listener).not.toHaveBeenCalled();
  });
});
