This is the most important design decision in the project. It's the mechanism that makes sure Company A can never see Company B's data, even when a developer makes a mistake.

## The core principle

**Safety must not depend on anyone remembering to do it.**

If every query needs a hand-written `tenantId` filter, then sooner or later one forgotten filter becomes a data leak. So the rule is enforced automatically, in one central place, and individual features never touch it.

## The five parts of the rule

### 1. The tenant comes from the server, never from the client

The client never says "I'm acting as tenant X" in a way the server simply trusts. On each request, the server works out the tenant itself:

1. Read the logged-in user from the auth cookie.
2. Read which workspace they're acting in (from the URL, e.g. `/w/acme/...`, or a header).
3. Look up their Membership for that workspace.
4. No membership means the request is rejected immediately (403, or 404 to avoid revealing the workspace exists).
5. If there is one, the request carries `{ userId, tenantId, role }` from here on.

### 2. A request context carries the tenant everywhere

Once resolved, `tenantId` and `role` are stored in a per-request context (in Node, this is what `AsyncLocalStorage` is for). Any code running during that request can read the tenant without it being passed through every function call. Two requests running at the same moment never mix up their contexts.

### 3. The database layer applies the filter automatically

A shared Mongoose plugin is attached to every tenant-owned model (Project, Task, Comment, Label). It does three things:

| Operation                           | What the plugin does                                                     |
| ----------------------------------- | ------------------------------------------------------------------------ |
| Read (`find`, `count`, `aggregate`) | Adds `tenantId = current tenant` to the filter                           |
| Create                              | Stamps `tenantId` onto the document, overriding anything the client sent |
| Update / Delete                     | Adds the same filter, so you can only change your own tenant's data      |

If a query runs with no tenant in context, the plugin **throws an error** instead of returning everything. This "fail closed" behavior is the safety net: forgetting the context produces a loud failure, not a silent leak.

### 4. Controlled escape hatch for system work

Some jobs legitimately cross tenants: a nightly cleanup, a billing sync, an admin script. These must use an explicit, clearly named bypass (something like "run as system"), so they're easy to find in code review and never happen by accident. Normal request code never has access to it.

### 5. Permissions check comes after tenancy

Two separate questions, in this order:

1. **Tenancy:** does this record belong to your workspace? If not, it doesn't exist as far as you're concerned.
2. **Permission:** does your role allow this action on it?

Failing the first always returns "not found", never "forbidden". That way a valid ID from another tenant reveals nothing.

## What this looks like for one request

```
Request: "Delete task 123"
   │
   ▼
Auth: who is this user?                      → Asha
   ▼
Resolve workspace + membership               → Acme, role = member
   ▼
Context set: { user, tenant: Acme, role }
   ▼
Permission check: can a member delete?       → only own tasks
   ▼
DB query (filter added automatically):
   find task 123 where tenantId = Acme       → found / not found
   ▼
Is it Asha's own task?                       → yes → delete
```

If task 123 belonged to another company, the query returns nothing, and the user gets "not found".

## Other places where tenancy must hold

The database isn't the only place data can leak. Plan for these now:

| Area                   | Rule                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------- |
| Caching (Redis)        | Every cache key includes the tenant id, e.g. `tenant:acme:projects`                     |
| Real-time (Phase 3)    | Socket rooms are per tenant; a user can only join rooms for workspaces they belong to   |
| File storage (Phase 3) | Files stored under a per-tenant path; signed URLs are issued only after a tenancy check |
| Search (Phase 3)       | Every search query is filtered by tenant                                                |
| Logs and errors        | Include the tenant id, but never leak another tenant's data in an error message         |
| Background jobs        | The job payload carries the tenant id and re-establishes the context before running     |
| URLs and IDs           | Never rely on IDs being hard to guess; always check the tenant                          |

## How we'll prove it works

Tenancy is only trustworthy if it's tested, so the test plan is written now:

1. **Read isolation:** create data in Tenant A, then confirm every list and get endpoint as Tenant B returns nothing.
2. **Write isolation:** as Tenant B, try to update or delete Tenant A's records by ID. It must fail.
3. **Spoofing:** send a body containing someone else's `tenantId`. It must be ignored.
4. **No-context safety:** run a query with no tenant set. It must throw.
5. **Cross-membership:** a user in two workspaces only ever sees the one they're currently acting in.
6. **Role per workspace:** Owner in one workspace, Viewer in another, and permissions follow the current workspace.

These run on every push in CI, so a future change that breaks isolation fails the build.

## Known trade-offs

- **Shared collections mean shared risk.** One bug in the plugin affects every tenant, which is exactly why it's centralized, small and heavily tested.
- **Noisy neighbors.** One huge tenant could slow others. That's acceptable for this project, and sharding by `tenantId` is the later fix.
- **Strict-isolation customers.** Some real enterprises demand their own database. Our design leaves that door open, since all access goes through one layer that could later route a tenant to its own database.
