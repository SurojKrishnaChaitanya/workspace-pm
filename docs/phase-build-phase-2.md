***

# Phase 2: Core product

Phase 1 gave us safe workspaces, people and roles. Phase 2 puts the actual product inside them: projects, a kanban board, tasks, labels and comments, with every action checked against a role.

## Steps

### Step 1: Permissions and team management

**Built:** one table in `packages/shared/src/permissions.ts` that answers "can role X do action Y?" (`can`, `canManageMember`, `assignableRoles`). The API and the web app use the same table, so a button is hidden exactly when the server would refuse. Members can be listed, have their role changed (compare-and-set, so two admins cannot overwrite each other) and be removed. Some actions are "own only": a member edits their own comments, an admin may delete anyone's.

### Step 2: Projects

**Built:** projects with a short key (`WEB`), default columns (To do, In progress, Done), archive and restore, and column add, rename, reorder and remove. A project's columns change through a revision counter (`columnsRev`), so two simultaneous edits never silently overwrite each other.

### Step 3: Tasks

**Built:** tasks numbered per project from an atomic counter (`WEB-12`), with assignee, priority, due date and labels. Order inside a column uses gapped decimal positions, so moving a card changes one record, not the whole column. Task lists page by task number.

### Step 4: Labels and comments

**Built:** workspace-wide labels (one per name, whatever the capitals) and comments on tasks with editing rules per role.

### Step 5: Board screen

**Built:** the projects list and the kanban board with drag and drop (`@dnd-kit`). Every card also has a "Move to column" menu for keyboards and touch screens. A real-browser run caught a one-slot-off bug in same-column reordering that unit tests had missed; the move rules now follow dnd-kit's own semantics.

### Step 6: Task panel and team settings

**Built:** a side panel for editing a task, its labels and comments, and a settings page with rename, members, invitations and labels.

### Step 7: Hardening

**Built:** the checks that only matter when many things happen at once, or when someone tries to cross a boundary.

- **Cross-workspace tests:** a person who belongs to two workspaces uses every route with the other workspace's ids; the answer is always the same 404 as "does not exist". Foreign assignees, labels and columns are refused.
- **Two real races found and fixed:**
  - _A task created or moved into a column while that column is being removed_ could leave a task in a column that no longer exists. Removal now marks the column first, then checks it is empty; task creation and moves re-check after writing and undo themselves if the column was just removed (the user sees a 409 asking them to reload).
  - _Two people adding or renaming columns at once_ could produce duplicate names or more than 12 columns. Both now use the same revision check as reordering, with a short retry.
- **Safety limits** (`packages/shared/src/limits.ts`): 50 projects per workspace, 5,000 tasks per project, 500 comments per task, 100 KB request bodies. The project and label caps are "soft": parallel requests can overshoot by a few.
- **Concurrency tests:** 14 parallel-request tests (unique task numbers, no lost columns or comments, one winner for duplicate names, delete racing edit gives no server error).
- **Seed script:** `npm run seed -w @app/api -- --yes` fills a database with a demo workspace through the same services the API uses. It prints the target database first, refuses to run twice, and `--reset` removes only the demo workspace and the `demo-*@example.com` accounts. The demo password is public, so it is for local databases only.
- **Index review:** no change needed. The new counts use the front part of indexes that already exist.

**Verification method:** each new rule was broken on purpose (14 such checks) and a test had to fail.

### Step 8: Wrap-up

**Built:** `apps/e2e`, browser tests that drive the system's real Chrome (Playwright, no browser download) through the real web app and real API routes.

- The API for these tests (`apps/api/src/scripts/e2e-server.ts`) runs on in-memory data pre-filled by the seed, so a run needs no database and always starts identical.
- 12 tests: login failure and success, staying signed in after a reload, redirect when signed out, the demo board, adding a task, **dragging a card with a real mouse**, the move menu, opening a task and posting a comment, closing the panel, a viewer who can only read, who sees the settings link, and the member list.
- Each change is checked after a reload, so "it looked right" is never mistaken for "it was saved".
- CI has a new `browser` job. Run locally with `npm run e2e -w @app/e2e`.
- Proof the tests bite: the server's move logic was broken on purpose and both move tests failed.

## What exists at the end of Phase 2

New areas on top of Phase 1:

```text
apps/api/src/{projects,tasks,labels,comments}/   routes, services, Mongo and in-memory stores
apps/api/src/tenant-services.ts                   one place that wires the workspace services
apps/api/src/scripts/                             seed and the browser-test server
apps/web/src/board/                               board, cards, task panel, comments
apps/web/src/components/settings/                 team settings sections
apps/e2e/                                         browser tests
packages/shared/src/                              permissions, limits and the shared types and rules
```

Roughly: 596 API tests, 145 web tests, 43 shared tests and 12 browser tests, plus about 120 more that run only against a real MongoDB.

## Problems met along the way (Phase 2)

| Problem                                                   | Fix                                                                          |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Same-column drag landed one slot off in real Chrome       | Use dnd-kit's `arrayMove` semantics; a below/above hint only between columns |
| Task panel form appeared twice                            | Two sibling components shared a React key; keys made unique                  |
| Orphan tasks possible when a column is removed mid-create | Mark, check, then remove; creators re-check and undo (Step 7)                |
| Duplicate or excess columns when two people edit at once  | Revision check with retry (Step 7)                                           |

## Where things were not fully proven in the build environment (Phase 2)

- The MongoDB versions of the new column-removal protocol could not run in the build environment; they are covered by the shared contract tests that run on your `TEST_MONGODB_URI` database and in CI.
- The browser tests use in-memory data, so they prove the screens and routes, not MongoDB. The MongoDB job proves the stores.

## Deferred to Phase 3

Real email and background queues, Redis for rate limiting and caching, audit logs, real-time updates (live boards), billing and SSO. Also: attachments, task search, project-level permissions.

## New rules from Phase 2

7. Any limit that is check-then-create is soft; if it must be exact, enforce it in the database.
8. Anything two people can change at once needs a compare-and-set (a revision or a filter on the old value), plus a test that forces the collision.
9. A feature is not done until a browser test has done it and reloaded the page.
