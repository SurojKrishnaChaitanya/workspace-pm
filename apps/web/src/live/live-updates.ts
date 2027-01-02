import { realtimeChangeSchema } from '@app/shared';
import type { RealtimeChange } from '@app/shared';
import { ApiError } from '../api/client';
import { workspaceApi } from '../api/endpoints';

/**
 * What a page hears about its workspace:
 *  - change: someone changed something (only the kind and ids, never content: ask the API for that)
 *  - resync: the connection was down and is back, so anything may have changed
 *  - gone:   the person is no longer a member of this workspace
 */
export type LiveEvent =
  { kind: 'change'; change: RealtimeChange } | { kind: 'resync' } | { kind: 'gone' };

export type LiveListener = (event: LiveEvent) => void;

/** The server pings every 25 seconds; this long without a word and the connection is dead. */
export const WATCHDOG_MS = 70_000;
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

interface Connection {
  listeners: Set<LiveListener>;
  close: () => void;
}
const connections = new Map<string, Connection>();

/**
 * Listens to one workspace. All pages that listen to the same workspace share ONE connection,
 * opened for the first of them and closed after the last. Returns the function that stops listening.
 * Where the browser has no EventSource, it does nothing: pages then simply do not update live.
 */
export function subscribeLive(slug: string, listener: LiveListener): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;

  let connection = connections.get(slug);
  if (!connection) {
    const listeners = new Set<LiveListener>();
    const created: Connection = {
      listeners,
      close: openConnection(slug, (event) => {
        for (const each of [...listeners]) each(event);
      }),
    };
    connections.set(slug, created);
    connection = created;
  }
  connection.listeners.add(listener);

  const current = connection;
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      current.close();
      if (connections.get(slug) === current) connections.delete(slug);
    }
  };
}

function openConnection(slug: string, emit: LiveListener): () => void {
  let source: EventSource | null = null;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let wasLive = false;
  let attempt = 0;

  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => reconnect(false), WATCHDOG_MS);
  };

  function hangUp() {
    clearTimeout(watchdog);
    source?.close();
    source = null;
  }

  function connect() {
    if (closed) return;
    const es = new EventSource(`/api/w/${encodeURIComponent(slug)}/events`, {
      withCredentials: true,
    });
    source = es;
    armWatchdog();

    es.addEventListener('ready', () => {
      attempt = 0;
      armWatchdog();
      // The first time is just "we are live"; any later time means we may have missed changes
      if (wasLive) emit({ kind: 'resync' });
      wasLive = true;
    });
    es.addEventListener('ping', armWatchdog);
    es.addEventListener('changed', (message) => {
      armWatchdog();
      try {
        const parsed = realtimeChangeSchema.safeParse(
          JSON.parse((message as MessageEvent).data as string),
        );
        if (parsed.success) emit({ kind: 'change', change: parsed.data });
      } catch {
        // A damaged message is ignored; the next resync catches anything it was about
      }
    });
    // The server ended the stream on purpose (login expiring, too many tabs): come straight back
    es.addEventListener('bye', () => reconnect(true));
    es.onerror = () => reconnect(false);
  }

  /**
   * Opens the connection again. First asks the normal API about the workspace, because that is
   * what renews an expired login, and what tells us the person was removed (404) or logged out.
   */
  function reconnect(immediately: boolean) {
    hangUp();
    if (closed) return;
    const delay = immediately ? 0 : Math.min(FIRST_RETRY_MS * 2 ** attempt, MAX_RETRY_MS);
    attempt += 1;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      void (async () => {
        try {
          await workspaceApi.get(slug);
        } catch (error) {
          if (closed) return;
          if (error instanceof ApiError && error.status === 404) {
            closed = true;
            emit({ kind: 'gone' });
          } else if (error instanceof ApiError && error.status === 401) {
            closed = true; // the session is over; the app is already sending the person to log in
          } else {
            reconnect(false); // offline or the server is busy: try again, slower
          }
          return;
        }
        connect();
      })();
    }, delay);
  }

  connect();

  return () => {
    closed = true;
    clearTimeout(retryTimer);
    hangUp();
  };
}
