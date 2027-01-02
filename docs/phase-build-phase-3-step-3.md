# Phase 3, Step 3: the audit log

## What it does

A permanent record of who did what in a workspace, readable by owners and admins at `/w/:slug/activity` (API: `GET /api/w/:slug/audit`, newest first, filter by `action` or `actorId`, page with `cursor`).

Recorded: workspace rename; members joining, leaving, being removed, role changes; invitations created and revoked; projects created, edited (which fields, not the values), archived, restored, column removed; tasks deleted; labels created and deleted; deleting someone else's comment. Not recorded: everyday edits, moves, comments you write or delete yourself.

## Decisions

- **Append-only.** The store has `append` and `list` only. The Mongo model also refuses update/delete operations unless running as system code (tests).
- **Retention.** MongoDB deletes events after 365 days (TTL index).
- **Never breaks the action.** The event is written after the action succeeded. If writing fails, the action stands and the failure is logged at error level with the workspace, actor, action and target, so it can be rebuilt by hand. Trade-off: a crash between the action and the write loses that one event. Writing both in one transaction would close that gap but needs a replica set and couples every service to it.
- **No secrets.** Details are small facts (from/to, role, key); text is cut to 200 characters, at most 10 facts. Invitation tokens and links are never in an event.
- **Names stay readable.** Events store ids and a label taken at the time, so a deleted project or a person who left still reads correctly.
- **Permission.** `audit.view` is owner and admin only; members and viewers get 403 and the page tells them so without asking the server.

## Where

`apps/api/src/audit/` (store, models, mongo-store, service, routes), `test/memory-audit-store.ts`, `test/audit-store-contract.ts`; shared `audit.ts`; web `ActivityPage.tsx`, `components/activity/`; browser tests `apps/e2e/tests/activity.spec.ts`.

## Checked by

Store contract (memory always, Mongo with `TEST_MONGODB_URI`), service tests, route tests for every recorded action, permission and cross-workspace tests, a "log is down but the action works" test, web tests, 3 browser tests. Mutation checks: 8 deliberate breakages, all caught.
Not yet proven on real MongoDB: the Mongo audit store and its immutability hooks (run `src/audit/mongo-store.integration.test.ts` with `TEST_MONGODB_URI`, a database with "test" in its name).
