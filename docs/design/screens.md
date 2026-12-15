## Screen map

```
Public:      Landing → Signup → Login → Forgot password
Onboarding:  Verify email → Create workspace (or accept invite)
App:         Dashboard → Project board → Task detail
             Team settings → Workspace settings
```

## 1. Login / Signup

```
┌──────────────────────────────┐
│          [Logo]              │
│                              │
│   Email     [______________] │
│   Password  [______________] │
│                              │
│   [        Log in        ]   │
│                              │
│   Forgot password?           │
│   New here? Create account   │
└──────────────────────────────┘
```

Signup adds name and workspace name fields. Invited users skip the workspace name and join the inviting workspace instead.

## 2. Dashboard (home after login)

```
┌─────────────────────────────────────────────────┐
│ [Workspace ▾]        [Search]       [Avatar ▾]  │
├──────────┬──────────────────────────────────────┤
│ Projects │  Welcome back, Asha                  │
│ My Tasks │                                      │
│ Team     │  My tasks due soon                   │
│ Settings │  ┌────────────────────────────────┐  │
│          │  │ Fix login bug     High   Nov 9 │  │
│          │  │ Write API docs    Med    Nov 12│  │
│          │  └────────────────────────────────┘  │
│          │                                      │
│          │  Projects            [+ New project] │
│          │  ┌──────┐ ┌──────┐ ┌──────┐          │
│          │  │Web   │ │Mobile│ │Q4    │          │
│          │  │12 open│ │5 open│ │8 open│         │
│          │  └──────┘ └──────┘ └──────┘          │
└──────────┴──────────────────────────────────────┘
```

The workspace switcher (top left) is where multi-tenancy becomes visible to the user.

## 3. Project board (the core screen)

```
┌─────────────────────────────────────────────────────┐
│ Web Redesign          [Filter ▾] [Assignee ▾] [+Task]│
├─────────────┬──────────────┬──────────────┬─────────┤
│ To Do (3)   │ In Progress  │ In Review    │ Done    │
│ ┌─────────┐ │ ┌──────────┐ │ ┌──────────┐ │┌───────┐│
│ │Design   │ │ │API setup │ │ │Login page│ ││Wirefr.││
│ │homepage │ │ │ 🔴 High  │ │ │ 🟡 Med   │ ││ ✓     ││
│ │ 🟡 Med  │ │ │ (AK)     │ │ │ (RS)     │ │└───────┘│
│ │ (AK)    │ │ └──────────┘ │ └──────────┘ │         │
│ └─────────┘ │              │              │         │
│ [+ Add]     │              │              │         │
└─────────────┴──────────────┴──────────────┴─────────┘
```

Each card shows title, priority, assignee initials and due date. Cards drag between columns. Viewers see the board but can't drag or add.

## 4. Task detail (side panel or modal)

```
┌───────────────────────────────────────┐
│ Design homepage                    [✕]│
│ Status [To Do ▾]  Priority [Med ▾]    │
│ Assignee [Asha ▾] Due [Nov 12]        │
│ Labels [design] [frontend] [+]        │
│                                       │
│ Description                           │
│ ┌───────────────────────────────────┐ │
│ │ Create the new hero section...    │ │
│ └───────────────────────────────────┘ │
│                                       │
│ Comments                              │
│ RS: Should we use the new brand? 2h   │
│ [Write a comment...]        [Send]    │
└───────────────────────────────────────┘
```

## 5. Team settings

```
┌───────────────────────────────────────────────┐
│ Team                       [+ Invite member]  │
├───────────────────────────────────────────────┤
│ Name       Email           Role        Action │
│ Asha K.    asha@co.com     Owner        —     │
│ Ravi S.    ravi@co.com     [Admin ▾]    Remove│
│ Meera P.   meera@co.com    [Member ▾]   Remove│
│                                               │
│ Pending invites                               │
│ sam@co.com    Member    [Resend] [Revoke]     │
└───────────────────────────────────────────────┘
```

The role dropdown only shows the roles the current user is allowed to assign, as set by the permission table you approved.

## What these screens tell us

Reading across them, the backend needs to support:

- **Per-workspace everything:** every screen lives inside the selected workspace
- **A "my tasks" query** across all projects (dashboard)
- **Task ordering within a column** (drag and drop has to save position)
- **Invite lifecycle:** pending, accepted, revoked, expired
- **Permission-aware UI:** buttons hidden or disabled by role

