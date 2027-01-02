import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { FakeEventSource } from '../test/fake-event-source';
import { WATCHDOG_MS, subscribeLive } from './live-updates';
import type { LiveEvent } from './live-updates';

const get = vi.hoisted(() => vi.fn());
vi.mock('../api/endpoints', () => ({ workspaceApi: { get } }));

/** Lets promises settle and timers of the given length run */
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe('live updates connection', () => {
  const heard: LiveEvent[] = [];
  const listener = (event: LiveEvent) => heard.push(event);
  const stops: Array<() => void> = [];
  // Each listener is its own function, like each page's own
  const listen = (slug = 'acme') => {
    const stop = subscribeLive(slug, (event) => listener(event));
    stops.push(stop);
    return stop;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.install();
    get.mockReset().mockResolvedValue({});
    heard.length = 0;
  });
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens one connection to the workspace, with the login cookie', () => {
    listen('my team');
    expect(FakeEventSource.urls).toEqual(['/api/w/my%20team/events']);
    expect(FakeEventSource.last.options?.withCredentials).toBe(true);
  });

  it('passes on changes, and ignores damaged or unknown messages', () => {
    listen();
    const es = FakeEventSource.last;
    es.emit('ready');
    es.emit('changed', { resource: 'tasks', projectId: 'p1' });
    es.emit('changed', { resource: 'secrets' });
    es.emit('changed', 'nonsense');
    es.emit('changed', { resource: 'labels', title: 'extra field is dropped' });

    expect(heard).toEqual([
      { kind: 'change', change: { resource: 'tasks', projectId: 'p1' } },
      { kind: 'change', change: { resource: 'labels' } },
    ]);
  });

  it('shares one connection between listeners, and closes it after the last one leaves', () => {
    const stopA = listen();
    const stopB = listen();
    expect(FakeEventSource.instances).toHaveLength(1);

    stopA();
    expect(FakeEventSource.last.closed).toBe(false);
    stopB();
    expect(FakeEventSource.last.closed).toBe(true);

    listen(); // a new listener opens a new connection
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('keeps separate connections for separate workspaces', () => {
    listen('a');
    listen('b');
    expect(FakeEventSource.urls).toEqual(['/api/w/a/events', '/api/w/b/events']);
  });

  it('does nothing in a browser without EventSource', () => {
    vi.unstubAllGlobals();
    expect(() => subscribeLive('acme', listener)()).not.toThrow();
    expect(heard).toEqual([]);
  });

  describe('when the connection drops', () => {
    it('checks the session, reconnects, and tells listeners to refresh everything', async () => {
      listen();
      FakeEventSource.last.emit('ready');
      FakeEventSource.last.fail();
      expect(FakeEventSource.last.closed).toBe(true);

      await advance(1000);
      expect(get).toHaveBeenCalledWith('acme'); // this is what renews an expired login
      expect(FakeEventSource.instances).toHaveLength(2);
      expect(heard).toEqual([]); // nothing yet: wait until the new connection is live

      FakeEventSource.last.emit('ready');
      expect(heard).toEqual([{ kind: 'resync' }]);
    });

    it('does not announce a resync for the very first connection', () => {
      listen();
      FakeEventSource.last.emit('ready');
      expect(heard).toEqual([]);
    });

    it('waits longer after each failed attempt, then starts over once connected', async () => {
      listen();
      FakeEventSource.last.fail(); // attempt 1: 1s
      await advance(999);
      expect(FakeEventSource.instances).toHaveLength(1);
      await advance(1);
      expect(FakeEventSource.instances).toHaveLength(2);

      FakeEventSource.last.fail(); // attempt 2: 2s
      await advance(1999);
      expect(FakeEventSource.instances).toHaveLength(2);
      await advance(1);
      expect(FakeEventSource.instances).toHaveLength(3);

      FakeEventSource.last.emit('ready');
      FakeEventSource.last.fail(); // connected in between: back to 1s
      await advance(1000);
      expect(FakeEventSource.instances).toHaveLength(4);
    });

    it('backs off further while the server cannot be reached at all', async () => {
      listen();
      get.mockRejectedValue(new ApiError(0, 'NETWORK', 'offline'));
      FakeEventSource.last.fail();
      await advance(1000); // check fails: no new connection, tries again later
      expect(FakeEventSource.instances).toHaveLength(1);
      get.mockResolvedValue({});
      await advance(2000);
      expect(FakeEventSource.instances).toHaveLength(2);
    });

    it('says "gone" and stops when the workspace is no longer there for this person (404)', async () => {
      listen();
      get.mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'Workspace not found'));
      FakeEventSource.last.fail();
      await advance(1000);
      expect(heard).toEqual([{ kind: 'gone' }]);
      await advance(60_000);
      expect(FakeEventSource.instances).toHaveLength(1); // no more attempts
    });

    it('stops quietly when the session is over (401): the app sends the person to log in', async () => {
      listen();
      get.mockRejectedValue(new ApiError(401, 'UNAUTHENTICATED', 'Log in'));
      FakeEventSource.last.fail();
      await advance(1000);
      expect(heard).toEqual([]);
      await advance(60_000);
      expect(FakeEventSource.instances).toHaveLength(1);
    });

    it('comes straight back when the server ends the stream on purpose', async () => {
      listen();
      FakeEventSource.last.emit('ready');
      FakeEventSource.last.emit('bye', { reason: 'no longer allowed' });
      await advance(0);
      expect(FakeEventSource.instances).toHaveLength(2);
    });
  });

  describe('a connection that went quiet', () => {
    it('is replaced when nothing, not even a ping, is heard for too long', async () => {
      listen();
      FakeEventSource.last.emit('ready');
      await advance(WATCHDOG_MS + 1000);
      expect(FakeEventSource.instances).toHaveLength(2);
      expect(FakeEventSource.instances[0]?.closed).toBe(true);
    });

    it('stays when pings keep coming', async () => {
      listen();
      FakeEventSource.last.emit('ready');
      for (let i = 0; i < 5; i += 1) {
        await advance(WATCHDOG_MS - 5000);
        FakeEventSource.last.emit('ping');
      }
      expect(FakeEventSource.instances).toHaveLength(1);
    });
  });

  it('stops everything when the last listener leaves during a reconnect', async () => {
    const stop = listen();
    FakeEventSource.last.fail();
    stop();
    await advance(60_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(get).not.toHaveBeenCalled();
  });
});
