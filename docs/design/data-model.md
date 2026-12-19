Embed small data that's always read together and doesn't grow without limit.
Reference anything that grows large, is queried on its own, or is shared.

## Relationship overview

```
User ──< Membership >── Tenant
                          │
          ┌───────────────┼────────────────┐
          │               │                │
      Invitation        Project          Label
                          │ (embeds columns)
                          │
                        Task ──< Comment
                          │
                      (labelIds → Label)
                      (assigneeId → User)
```

`──<` means "one to many". User and Tenant are many-to-many through Membership.

## Global collections (not owned by one tenant)

### User

| Field           | Notes                  |
| --------------- | ---------------------- |
| `_id`           |                        |
| `email`         | Unique, lowercased     |
| `name`          |                        |
| `passwordHash`  | Never the raw password |
| `emailVerified` | Boolean                |
| `createdAt`     |                        |

### Tenant (the workspace)

| Field       | Notes                                 |
| ----------- | ------------------------------------- |
| `_id`       |                                       |
| `name`      |                                       |
| `slug`      | Unique, used in URLs                  |
| `ownerId`   | The single Owner (a User)             |
| `plan`      | `free` for now; used by billing later |
| `createdAt` |                                       |

### Session (refresh tokens)

| Field             | Notes                                   |
| ----------------- | --------------------------------------- |
| `userId`          |                                         |
| `tokenHash`       | Store a hash, not the token             |
| `expiresAt`       | TTL index auto-deletes expired sessions |
| `userAgent`, `ip` | Useful for "log out other devices"      |

## The link between users and workspaces

### Membership

| Field      | Notes                                |
| ---------- | ------------------------------------ |
| `tenantId` |                                      |
| `userId`   |                                      |
| `role`     | `owner`, `admin`, `member`, `viewer` |
| `joinedAt` |                                      |

This is where roles live. Unique index on `(tenantId, userId)` so nobody joins twice.

### Invitation

| Field       | Notes                                       |
| ----------- | ------------------------------------------- |
| `tenantId`  |                                             |
| `email`     | Who was invited                             |
| `role`      | Role they'll get on joining                 |
| `tokenHash` |                                             |
| `status`    | `pending`, `accepted`, `revoked`, `expired` |
| `invitedBy` | User id                                     |
| `expiresAt` |                                             |

## Tenant-owned collections (every document carries `tenantId`)

### Project

| Field                 | Notes                                 |
| --------------------- | ------------------------------------- |
| `tenantId`            |                                       |
| `name`, `description` |                                       |
| `createdBy`           |                                       |
| `archived`            | Boolean                               |
| `columns`             | Embedded array: `{ id, name, order }` |

Columns are embedded because a project has a handful, they're always loaded with the board, and they never grow large. It also lets each project name its own columns later without a redesign.

### Task

| Field                                 | Notes                                                    |
| ------------------------------------- | -------------------------------------------------------- |
| `tenantId`                            | Copied here directly, not only reachable via the project |
| `projectId`                           |                                                          |
| `columnId`                            | Which column it sits in                                  |
| `position`                            | Number that decides order within a column                |
| `title`, `description`                |                                                          |
| `assigneeId`                          | User, optional                                           |
| `priority`                            | `low`, `medium`, `high`                                  |
| `dueDate`                             | Optional                                                 |
| `labelIds`                            | Array of Label ids                                       |
| `createdBy`, `createdAt`, `updatedAt` |                                                          |

Two decisions here are worth understanding:

- **`tenantId` on every document.** Even though a task belongs to a project that belongs to a tenant, we store `tenantId` on the task itself. That lets the automatic tenant filter work on every collection the same way, with no joins to check ownership.
- **`position` as a number with gaps.** Instead of 1, 2, 3, use 1000, 2000, 3000. Dropping a card between two others gives it the midpoint (e.g. 1500), so one drag updates one document instead of renumbering the whole column.

### Comment

| Field                   | Notes |
| ----------------------- | ----- |
| `tenantId`, `taskId`    |       |
| `authorId`              |       |
| `body`                  |       |
| `createdAt`, `editedAt` |       |

Comments are a separate collection, not embedded in tasks, because a task can collect unlimited comments.

### Label

| Field           | Notes |
| --------------- | ----- |
| `tenantId`      |       |
| `name`, `color` |       |

Labels live at workspace level so every project can reuse them. Unique on `(tenantId, name)`.

## Indexes to plan for

The pattern: `tenantId` first, then whatever you filter or sort by.

| Collection | Index                                       | Serves                       |
| ---------- | ------------------------------------------- | ---------------------------- |
| Membership | `(tenantId, userId)` unique                 | Role lookup on every request |
| Membership | `(userId)`                                  | "Which workspaces am I in?"  |
| Project    | `(tenantId, archived)`                      | Project list                 |
| Task       | `(tenantId, projectId, columnId, position)` | Rendering a board            |
| Task       | `(tenantId, assigneeId, dueDate)`           | The dashboard's "my tasks"   |
| Comment    | `(tenantId, taskId, createdAt)`             | Loading a task's comments    |
| Invitation | `(tenantId, email)`                         | Preventing duplicate invites |
| Session    | TTL on `expiresAt`                          | Automatic cleanup            |
