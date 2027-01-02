# Phase 3, Step 4: live updates

## What it does

Open boards, task comments, the project list and the team settings refresh by themselves when someone else changes something. Nobody has to reload. A person who is removed from a workspace while looking at it is taken out at once.

## How it works

1. Each open workspace page shares ONE connection to `GET /api/w/:slug/events` (server-sent events, via the browser's `EventSource`).
2. After any request that changes something succeeds, the server publishes a small message on a **bus**: `{ resource: "tasks", projectId, taskId }`. One middleware in the workspace router works the message out from the address, so a new route is announced without anyone remembering to.
3. Every connection of that workspace gets the message. The page then **asks the normal API** for the fresh data, which checks permissions like any request.

### Decisions

- **Messages carry ids, never content.** A live message cannot leak a task title or a comment, whatever goes wrong. The shared schema (`realtimeChangeSchema`) strips anything extra, also for messages that arrive through Redis.
- **No Redis needed, but better with it.** Without `REDIS_URL` the bus works inside one server. With it, each server delivers locally at once and also publishes on a Redis channel; the other servers pass it to their own browsers (a server ignores its own message coming back). If Redis is down, everything on this server still works; changes made through other servers are missed until the browser's connection is renewed.
- **Removed means cut off.** Removing or leaving a workspace is itself announced, and the removed person's streams close at once. Backstop: every minute each stream re-checks the login and the membership, so a removal announced while Redis was down is still caught. A stream also ends when the login token expires; the browser then renews the login (through the normal API) and reconnects.
- **Limits.** 5 streams per person per server (the oldest closes), 10,000 per server (then 429). Pings every 25 s; the page reconnects if it hears nothing for 70 s (a connection that silently died).
- **A gap means a full refresh.** When the connection comes back after a drop, pages reload everything, because messages in the gap are lost.
- **The board is careful.** New data is taken over only when nothing is being dragged or saved on this screen, and never data older than something just done here (the card would jump back). A half-written comment or an open edit form is never touched.
- **Not live:** the Activity page (it reads when opened), and anything the browser cannot do without `EventSource`, which simply works as before.

## Running it for real

- Reverse proxies must not buffer or time out the stream. The server sends `X-Accel-Buffering: no` for nginx; give `/api/w/*/events` a read timeout of more than 60 s (the 25 s pings keep it alive).
- `TRUST_PROXY`, `REDIS_URL` and the rest are unchanged. Nothing new to configure.
- On shutdown the server ends every stream first, so it can stop cleanly.

## Where

API: `apps/api/src/realtime/` (`bus.ts`, `redis-bus.ts`, `publisher.ts`, `stream.ts`, `index.ts`). Shared: `packages/shared/src/realtime.ts`. Web: `apps/web/src/live/` (`live-updates.ts` the connection, `useLive.ts` the hooks, `WorkspaceLive.tsx` the route wrapper). Tests: `*.test.ts` next to each, `realtime/stream.routes.test.ts`, `pages/live.test.tsx`, `apps/e2e/tests/live.spec.ts` (two real browsers).

## Checked by

Bus tests (memory; real Redis with `TEST_REDIS_URL`: two buses act as two servers), the address-to-message table, stream tests over a real HTTP server (who may connect, ids only, nothing for refused requests, workspaces apart, removal, leaving, token expiry, Redis-down check, limits, shutdown), connection tests in the browser code (reconnect, backoff, resync, gone, watchdog), page tests, two-browser tests. Mutation checks on both sides: every deliberate breakage caught (one needed a stronger test, added).
