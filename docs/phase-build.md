# How TaskHive was built: Phase 0 and Phase 1

This is the build log for the planning phase and the foundation phase: what was decided, in what order, why, and how each step was checked. It is meant for anyone (including future you) who needs to understand why the code looks the way it does.

## The project in one paragraph

TaskHive is a multi-tenant project-management platform in the style of Jira or Asana. Many companies ("workspaces", called **tenants** in the code) share one application and one database, and none of them may ever see another's data. People can belong to several workspaces and hold a different role in each. The stack is MERN with TypeScript: MongoDB (Atlas), Express, React (Vite) and Node, in an npm-workspaces monorepo.

## Phases at a glance

| Phase | Name                | Status | Result                                                                                                  |
| ----- | ------------------- | ------ | ------------------------------------------------------------------------------------------------------- |
| 0     | Planning            | Done   | Scope, roles, screens, data model and the tenancy rule, all approved before any code                    |
| 1     | Foundation          | Done   | Tooling, API skeleton, authentication, tenant layer, invitations, isolation tests, login screens and CI |
| 2     | Core product        | Next   | Projects, kanban board, tasks, comments, labels, full permission table                                  |
| 3     | Enterprise features | Later  | Real email, queues and caching (Redis), audit logs, real-time, billing, SSO                             |
| 4     | Production          | Later  | Deployment, monitoring, backups, security review                                                        |

---

## Phase 0: Planning

Nothing was built. The goal was to make the decisions that are expensive to change later, in a form that could be approved one piece at a time.

### Decisions made and approved

| Topic            | Decision                                                                                                                                                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project          | A multi-tenant SaaS project-management platform, built on the MERN stack                                                                                                                                                                       |
| MVP scope        | Accounts, workspaces, projects, tasks, kanban board, comments and labels, team management, role-based access, tenant isolation                                                                                                                 |
| Deferred         | Billing, audit logs, real-time updates, SSO, and anything else enterprise-only                                                                                                                                                                 |
| Roles            | Owner, Admin, Member, Viewer, with a permission table. Roles live on the **membership** (user + workspace), never on the user                                                                                                                  |
| Screens          | Login and signup, dashboard, project board, task detail, team settings                                                                                                                                                                         |
| Data model       | User, Tenant, Session, Membership, Invitation, Project (with embedded columns), Task, Comment, and workspace-level Label                                                                                                                       |
| Tenancy          | Shared collections; every tenant-owned document carries a `tenantId`                                                                                                                                                                           |
| Tenant selection | The workspace is identified by the URL path: `/w/:slug/...` in the app and `/api/w/:slug/...` in the API. The server decides the tenant; the client can never name one in a header or body                                                     |
| Isolation rules  | A per-request context carries the workspace; a Mongoose plugin adds the `tenantId` filter automatically and **fails closed** (no workspace means an error, not everyone's data); an explicit, restricted "system" escape hatch exists for jobs |
| Not-found rule   | Another workspace's records always answer **404, never 403**, so the API never confirms that something exists                                                                                                                                  |
| Backend          | Plain Express (not NestJS)                                                                                                                                                                                                                     |
| Package manager  | npm workspaces (not pnpm)                                                                                                                                                                                                                      |

### Why these choices

- **Shared collections with a `tenantId`** keeps operations simple and cheap compared with a database per customer, but it makes isolation a code responsibility. That is why Phase 0 insisted on automatic enforcement and on tests that fail the build if it breaks.
- **Slug in the URL** makes every request self-describing and bookmarkable, and lets the server check "is this user a member of this workspace?" on every request instead of trusting a token.
- **404 instead of 403** removes a side channel: an attacker cannot probe which workspaces or records exist.
- **Roles on the membership** is what allows one person to be Owner of one workspace and Viewer of another.

---

## Phase 1: Foundation

Nine steps, each following the same loop: explain the step, get approval, build it, **verify it** (format, lint, types, build, tests, and deliberately breaking things to prove the tests notice), then hand over the files.

### Working agreements

- New files are delivered as a zip that keeps the folder paths. Changes to existing files are given as the specific edits to make.
- Secrets are never put in the repository or in chat. `.env` is git-ignored.
- Anything that could not be run in the build environment is said plainly, together with how to run it.

### Step 1: Monorepo and tooling

**Built:** the repository skeleton and the rules every later step relies on.

- npm workspaces: `apps/api`, `apps/web`, `packages/shared`
- TypeScript base config shared by all packages; ESLint (flat config), Prettier, EditorConfig
- Husky and lint-staged: formatting and linting run on every commit
- Vitest for tests, `tsx` for running the API in development, Vite for the web app
- `packages/shared`: types and validation rules (Zod) used by both the API and the web app, so they can never disagree
- `.env.example`, `.nvmrc`, `.gitignore`

**Decisions:** Vite + TypeScript for the frontend; Node 22 or newer; npm 11.

### Step 2: Infrastructure (database)

**Planned:** Docker Compose for MongoDB and Redis. **Changed:** Docker was too heavy for the development computer, so it was dropped.

**Result:** a free **MongoDB Atlas (M0)** cluster is the database. Redis is not needed until Phase 3 and was deferred. The database is created automatically on first connection; the app builds its collections and indexes at startup.

### Step 3: Backend skeleton

**Built:** the API shell that everything else plugs into.

- `createApp({ ... })` takes all its dependencies as arguments, so tests run it with no real database or environment
- Validated environment config (the API refuses to start with a clear message if something is missing)
- Pino logging with a request id on every request (`X-Request-Id`)
- One error format for every failure: `{ error: { code, message, details?, requestId } }`
- A `validate` middleware that checks body, query and params against Zod schemas
- Health endpoints: `/api/health` (process alive) and `/api/health/ready` (database reachable)
- helmet and CORS, graceful shutdown, clear fatal error if MongoDB cannot be reached

### Step 4: Authentication

**Built:** accounts and sessions, designed so that a stolen database or a stolen token does as little harm as possible.

| Concern            | Approach                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Passwords          | scrypt (N=2^15, r=8, p=3) from Node's own crypto, salted, Unicode-normalised, stored with their parameters so they can be upgraded later               |
| Login              | Short-lived access token (15 minutes, signed JWT carrying **only the user id**) plus a rotating opaque refresh token (30 days)                         |
| Cookies            | Both are httpOnly, SameSite=Lax cookies (Secure in production), so page JavaScript can never read them. The refresh cookie is sent only to `/api/auth` |
| Stolen refresh     | Only the hash of each refresh token is stored. Using an old token a second time is detected and **revokes the whole session**                          |
| Email verification | Single-use hashed token, 24 hours                                                                                                                      |
| Password reset     | Single-use hashed token, 1 hour; resetting revokes every session                                                                                       |
| Enumeration        | Signup, login and forgot-password answer the same way whether or not an address has an account                                                         |
| Abuse              | Rate limiting on the sensitive endpoints                                                                                                               |
| Email              | A console mailer that prints the email, including links, in development. A real provider arrives in Phase 3                                            |

**Pattern introduced:** every data area sits behind a **store interface** (`AuthStore`). There is a MongoDB implementation, an in-memory one for tests, and one shared **contract test** that runs against both, so they cannot drift apart. The same pattern was reused for workspaces and invitations.

**Verification:** the tests include "mutation checks": removing a security rule on purpose (for example, session revocation on password reset) and confirming a test fails, then restoring it.

### Step 5: The tenant layer

**Built:** the machinery from the Phase 0 tenancy rule.

- **Request context** (`tenancy/context.ts`): the current workspace, user and role travel with the request using Node's AsyncLocalStorage, so no function needs a `tenantId` argument.
- **Tenant plugin** (`tenancy/tenant-plugin.ts`): added to any tenant-owned model with `schema.plugin(tenantPlugin)`. It then guarantees:
  - every find, count, update, delete and aggregation is limited to the current workspace
  - every new document is stamped with the current workspace, ignoring whatever the client sent
  - `tenantId` can never be changed afterwards
  - with no workspace in scope, every operation fails instead of returning everything
  - operations that cannot be scoped (`bulkWrite`, `estimatedDocumentCount`, aggregation stages that reach other collections such as `$lookup`) are refused
- **`runAsSystem(reason, fn)`**: the only escape hatch, for background jobs. An ESLint rule blocks importing it anywhere except jobs, scripts and the tenancy code.
- **Workspaces:** `POST /api/workspaces` creates a workspace and its owner membership in one MongoDB transaction (verified email required). `GET /api/workspaces` lists your own.
- **`/api/w/:slug/...`:** a middleware looks up the membership on every request. No workspace, or no membership, gives the same 404; otherwise the rest of the request runs inside that workspace.

**Testing trick worth knowing:** the plugin tests need no database. Setting `bufferCommands: false` makes Mongoose run all of the plugin's code and then fail at the driver, which lets the test inspect the exact filter that would have been sent.

### Step 6: Invitations

**Built:** adding people to a workspace.

- `POST /api/w/:slug/invitations` (owner or admin): sends an emailed link, valid 7 days, usable once. Re-inviting the same address cancels the older link.
- `GET` lists pending invitations; `DELETE /:id` revokes one.
- `POST /api/invitations/accept`: the invited person accepts. They must be logged in with a **verified email that matches** the invited address.
- Accepting marks the invitation used **and** creates the membership in one transaction, so two people racing for one link cannot both win.
- Only the hash of the token is stored; the API response never contains the token. Unknown, used, revoked and expired links all give the same answer.

**Role rules (decided during the build; revisit if you disagree):**

- Owners and admins can invite and revoke.
- Only an owner can invite an admin (or revoke an admin invitation), so admins cannot promote people to their own level.
- Nobody can be invited as an owner.

### Step 7: The tenant-isolation test suite

**Built:** the permanent safety net. If any of these fail, one workspace can reach another's data.

- **HTTP isolation suite:** reads the routes straight from the real router, so routes added in later phases are covered automatically. For every route it checks: anonymous gets 401; outsiders get a 404 identical to "no such workspace"; fake tenant ids in headers, body or query change nothing; the login token carries no workspace or role.
- **Model registry test:** every Mongoose model must either use the tenant plugin or be on an explicit "global" list with a written reason. A new `Task` model without the plugin fails the build.
- **Source guards:** production code may not use raw collection access, read a workspace from request input, or use `runAsSystem` outside jobs and scripts.
- **Real-database end-to-end test:** the whole stack against real MongoDB with a small stand-in model.
- **Concurrency test:** 200 interleaved operations from different workspaces never pick up each other's context.

### Step 8: React skeleton and login screens

**Built:** `apps/web`.

- Pages: log in, sign up, forgot and reset password, verify email, accept invitation, your workspaces (list and create), a workspace page showing your role, not-found
- An API client that sends cookies, turns every error into one shape, and **renews an expired login automatically**. Calls that fail together share one renewal, because each renewal rotates the token
- Route guards: anonymous visitors are sent to the login page and brought back afterwards (for example to an invitation link)
- The `next=` redirect accepts only in-app paths, so a crafted link cannot send a user to another site
- Forms reuse the server's validation rules, ignore double submits, and show server messages next to the right field
- Dark and light styling that follows the system setting; accessible labels and error announcements

**Verification:** 66 component and client tests, plus a real-browser run (headless Chromium against the real API code) covering signup, verification, workspace creation, staying logged in after reload, invitation acceptance, silent session renewal and logout.

### Step 9: Continuous integration

**Built:** `.github/workflows/ci.yml`, run on every pull request and every push to `main`.

- **checks:** `npm ci`, formatting, lint, types, build and all tests (including the isolation suite)
- **mongo-integration:** starts MongoDB 7 as a one-member replica set (needed for transactions) and runs the API tests against it. A guard test makes this job fail if the database variable is missing, so it can never pass by testing nothing
- **audit:** `npm audit` on production dependencies; reports but does not block
- Dependabot for weekly dependency updates, a pull-request checklist that includes the isolation rules, and a README

**Result:** the first pull request passed all jobs, which confirmed the MongoDB code paths from Steps 4 to 7 on a real database.

---

## What exists at the end of Phase 1

```text
taskhive/
├── apps/
│   ├── api/src/
│   │   ├── auth/         signup, login, sessions, email tokens
│   │   ├── tenancy/      request context, tenant plugin, isolation tests
│   │   ├── workspaces/   workspaces, memberships, invitations
│   │   ├── middleware/   errors, logging, validation
│   │   ├── routes/       health and router wiring
│   │   └── test/         in-memory stores, contract tests, helpers
│   └── web/src/
│       ├── api/          API client with automatic login renewal
│       ├── auth/         login state and route guards
│       ├── pages/        all screens
│       └── components/   shared UI pieces
├── packages/shared/      types and validation shared by api and web
├── docs/                 this file
└── .github/              CI, Dependabot, PR template
```

Roughly: 290 API tests, 66 web tests and a handful of shared tests, plus around 40 tests that run only against a real MongoDB (set `TEST_MONGODB_URI`, or let CI run them).

## Problems met along the way (and the fixes)

| Problem                                                              | Fix                                                                                      |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| First API test hung because the server's `listening` event raced     | Start the server inside `beforeAll`                                                      |
| `npm test` failed on Windows with a missing Rolldown binding         | Delete `node_modules` and `package-lock.json`, reinstall (npm's optional-dependency bug) |
| Docker too heavy                                                     | Replaced by MongoDB Atlas                                                                |
| Integration test used a placeholder host from the instructions       | Derive `TEST_MONGODB_URI` from `.env` with the database name `taskhive_test`             |
| Model-registry test compared Windows paths (`\`) with `/`            | Normalise path separators in the test                                                    |
| Logout left an unhandled error when the server call failed           | Logout now always clears the browser state, even if the server cannot be told            |
| Forms sent the raw email instead of the trimmed, lower-cased version | Forms submit the validated values                                                        |
| A double submit slipped through between two renders                  | In-flight guard uses a ref, with a test that fires two submits in the same instant       |

## Where things were not fully proven in the build environment

- The MongoDB-backed code could not be run in the build environment. It was type-checked there, then proven on the user's Atlas cluster (signup and sign-in) and by the CI MongoDB job.
- Email is printed to the API terminal; no real email is sent until Phase 3.
- Rate limiting is in memory per server process; a shared store comes with Redis in Phase 3.

## Deferred to later phases

- **Phase 2:** projects, tasks, comments, labels; the full permission table ("can role X do action Y"); removing members and changing roles; checking at invite time whether the person is already a member; an invitation preview for the accept page
- **Phase 3:** real email delivery and background queues, Redis for rate limiting and caching, audit logs, real-time updates, billing
- **Phase 4:** deployment, monitoring, backups, pinning CI actions to commit hashes, security review

## Rules to keep following

1. Every new tenant-owned model uses `schema.plugin(tenantPlugin)`. A global model needs an entry, with a reason, in `GLOBAL_MODELS`.
2. Every in-workspace route lives under `/api/w/:slug` so the isolation suite covers it automatically.
3. Never read a workspace or tenant id from the request body, query or headers.
4. Never use `Model.collection` or the raw driver.
5. Do not edit the isolation tests to make a change pass; fix the code.
6. Prove a new safety rule by breaking it on purpose and watching a test fail.
