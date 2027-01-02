import type { RealtimeChange } from '@app/shared';
import { Router } from 'express';

import type { AuthService } from '../auth/auth.service.js';
import { getAuth } from '../auth/authenticate.js';
import { ACCESS_COOKIE } from '../auth/constants.js';
import { RateLimitedError, UnauthenticatedError } from '../lib/errors.js';
import { getResolvedWorkspace } from '../tenancy/resolve-tenant.js';
import type { WorkspaceService } from '../workspaces/workspace.service.js';
import type { RealtimeBus } from './bus.js';

export interface StreamOptions {
  /** A "ping" sent now and then: keeps proxies from closing the connection, and tells the page it is alive */
  heartbeatMs: number;
  /** How often to check the person is still logged in and still a member */
  recheckMs: number;
  /** Open streams per person on this server; opening another closes the oldest (one per tab) */
  maxPerUser: number;
  /** Open streams on this server in all; beyond this, new ones are refused */
  maxTotal: number;
}

export const DEFAULT_STREAM_OPTIONS: StreamOptions = {
  heartbeatMs: 25_000,
  recheckMs: 60_000,
  maxPerUser: 5,
  maxTotal: 10_000,
};

export interface StreamDeps {
  bus: Pick<RealtimeBus, 'subscribe'>;
  auth: Pick<AuthService, 'authenticate'>;
  workspaces: Pick<WorkspaceService, 'resolve'>;
  options?: Partial<StreamOptions>;
}

interface OpenStream {
  close: (reason: string) => void;
}

/**
 * GET /api/w/:slug/events: a connection that stays open and carries live "something changed"
 * messages (server-sent events). Mounted inside the workspace router, so by the time a request
 * gets here the person is logged in and a member.
 *
 * It ends, and the browser reconnects, when:
 *  - the person is removed from the workspace (at once: the removal is itself announced),
 *  - their login token has expired or the membership is gone (checked every minute, which also
 *    covers a removal announced while Redis was down),
 *  - the server shuts down, or the person opens more tabs than allowed.
 */
export function createStreamRouter({ bus, auth, workspaces, options }: StreamDeps) {
  const settings = { ...DEFAULT_STREAM_OPTIONS, ...options };
  const router = Router({ mergeParams: true });
  const byUser = new Map<string, Set<OpenStream>>();
  let total = 0;

  router.get('/', (req, res) => {
    const { userId } = getAuth(req);
    const membership = getResolvedWorkspace(res);
    const token = String(req.cookies?.[ACCESS_COOKIE] ?? '');
    if (total >= settings.maxTotal) {
      throw new RateLimitedError('Too many live connections right now. Try again shortly.');
    }

    // One per tab, within reason: the oldest goes when a person has too many
    const mine = byUser.get(userId) ?? new Set<OpenStream>();
    byUser.set(userId, mine);
    while (mine.size >= settings.maxPerUser) {
      const oldest = mine.values().next().value as OpenStream;
      oldest.close('too many connections');
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Tell nginx and similar proxies not to hold messages back
      'X-Accel-Buffering': 'no',
    });
    req.socket.setTimeout(0);
    req.socket.setNoDelay(true);

    let open = true;
    const write = (text: string) => {
      if (open) res.write(text);
    };
    const send = (event: string, data: unknown) =>
      write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    const stream: OpenStream = {
      close(reason) {
        if (!open) return;
        send('bye', { reason });
        open = false;
        clearInterval(heartbeat);
        clearInterval(recheck);
        unsubscribe();
        mine.delete(stream);
        if (mine.size === 0 && byUser.get(userId) === mine) byUser.delete(userId);
        total -= 1;
        res.end();
      },
    };
    total += 1;
    mine.add(stream);

    const unsubscribe = bus.subscribe(membership.workspace.id, (change: RealtimeChange) => {
      if (change.resource === 'members' && change.removed && change.userId === userId) {
        stream.close('removed');
      } else {
        send('changed', change);
      }
    });

    // A real (named) event, not a comment line: browsers hide comments from the page, and the
    // page uses these to notice a connection that has silently died
    const heartbeat = setInterval(() => send('ping', {}), settings.heartbeatMs);
    const recheck = setInterval(() => {
      void checkStillAllowed(token, userId, membership.workspace.slug).then((allowed) => {
        if (!allowed) stream.close('no longer allowed');
      });
    }, settings.recheckMs);

    // Retry quickly if the connection drops; "ready" tells the page it is now live
    write('retry: 3000\n\n');
    send('ready', {});

    res.on('close', () => stream.close('closed'));
  });

  /** False only when we are sure; a database hiccup must not cut everyone off. */
  async function checkStillAllowed(token: string, userId: string, slug: string): Promise<boolean> {
    try {
      await auth.authenticate(token);
      return (await workspaces.resolve(userId, slug)) !== null;
    } catch (err) {
      return !(err instanceof UnauthenticatedError);
    }
  }

  return {
    router,
    /** Ends every open stream, for a clean shutdown: the server cannot stop while they are open */
    closeAll() {
      for (const set of [...byUser.values()])
        for (const stream of [...set]) stream.close('shutdown');
    },
    openCount: () => total,
  };
}
