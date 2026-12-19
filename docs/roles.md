## User roles and permissions

Four roles, set per workspace. Remember that roles live on the membership, so the same person can be an Owner in one workspace and a Viewer in another.

| Action                       | Owner |      Admin       |  Member  | Viewer |
| ---------------------------- | :---: | :--------------: | :------: | :----: |
| View projects and tasks      |  ✅   |        ✅        |    ✅    |   ✅   |
| Comment on tasks             |  ✅   |        ✅        |    ✅    |   ❌   |
| Create and edit tasks        |  ✅   |        ✅        |    ✅    |   ❌   |
| Delete tasks                 |  ✅   |        ✅        | Own only |   ❌   |
| Create projects              |  ✅   |        ✅        |    ✅    |   ❌   |
| Edit and archive projects    |  ✅   |        ✅        | Own only |   ❌   |
| Invite and remove members    |  ✅   |        ✅        |    ❌    |   ❌   |
| Change member roles          |  ✅   | Below Admin only |    ❌    |   ❌   |
| Workspace settings           |  ✅   |        ✅        |    ❌    |   ❌   |
| Billing and delete workspace |  ✅   |        ❌        |    ❌    |   ❌   |
| Transfer ownership           |  ✅   |        ❌        |    ❌    |   ❌   |

### Rules worth noting

- Every workspace has exactly one Owner at a time.
- The Owner can't be removed or demoted without transferring ownership first.
- Admins can't promote anyone to Admin or above, which prevents privilege escalation.
- Viewers are mainly for clients or stakeholders who only need to watch progress.
