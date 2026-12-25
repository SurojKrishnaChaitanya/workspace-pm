import type {
  CreateWorkspaceInput,
  WorkspaceListResponse,
  WorkspaceMembership,
  MemberListResponse,
  UpdateMemberRoleInput,
} from '@app/shared';
import { Router } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import { createAuthenticate, createRequireVerifiedEmail, getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { createResolveTenant, getResolvedWorkspace } from '../tenancy/resolve-tenant.js';
import type { WorkspaceService } from './workspace.service.js';
import { createWorkspaceInvitationsRouter } from './invitation.routes.js';
import type { InvitationService } from './invitation.service.js';
import { createWorkspaceSchema, renameWorkspaceSchema, updateMemberRoleSchema } from '@app/shared';
import { requirePermission } from '../tenancy/require-permission.js';
import { actorOf } from './actor.js';
import { createProjectsRouter } from '../projects/project.routes.js';
import type { TenantServices } from '../tenant-services.js';
import { createTasksRouter } from '../tasks/task.routes.js';
import { createCommentsRouter } from '../comments/comment.routes.js';
import { createLabelsRouter } from '../labels/label.routes.js';

export interface WorkspaceRouterDeps {
  auth: Pick<AuthService, 'authenticate' | 'getUser'>;
  workspaces: WorkspaceService;
  invitations: InvitationService;
  tenantServices: TenantServices;
}

/** /api/workspaces: the signed-in user's own list of workspaces, and creating a new one. */
export function createWorkspaceRouter({ auth, workspaces }: WorkspaceRouterDeps) {
  const router = Router();
  const authenticate = createAuthenticate(auth);
  const requireVerifiedEmail = createRequireVerifiedEmail(auth);

  router.get('/', authenticate, async (req, res) => {
    const list = await workspaces.listForUser(getAuth(req).userId);
    res.json({ workspaces: list } satisfies WorkspaceListResponse);
  });

  router.post(
    '/',
    authenticate,
    requireVerifiedEmail,
    validate({ body: createWorkspaceSchema }),
    async (req, res) => {
      const { name } = req.body as CreateWorkspaceInput;
      const created = await workspaces.create(getAuth(req).userId, name);
      res.status(201).json(created satisfies WorkspaceMembership);
    },
  );

  return router;
}

/**
 * /api/w/:slug/...  Everything under here runs inside one workspace. Phase 2 mounts projects,
 * tasks, comments and so on on this router, and the tenant plugin protects all of them.
 */
export function createTenantRouter({
  auth,
  workspaces,
  invitations,
  tenantServices,
}: WorkspaceRouterDeps) {
  const router = Router({ mergeParams: true });

  router.use(createAuthenticate(auth), createResolveTenant(workspaces));

  router.get('/', (_req, res) => {
    res.json(getResolvedWorkspace(res) satisfies WorkspaceMembership);
  });
  router.patch(
    '/',
    requirePermission('workspace.rename'),
    validate({ body: renameWorkspaceSchema }),
    async (req, res) => {
      const { name } = req.body as CreateWorkspaceInput;
      const workspace = await workspaces.rename(actorOf(getAuth(req).userId, res), name);
      res.json({ workspace, role: getResolvedWorkspace(res).role } satisfies WorkspaceMembership);
    },
  );

  router.get('/members', requirePermission('member.view'), async (req, res) => {
    const members = await workspaces.listMembers(actorOf(getAuth(req).userId, res));
    res.json({ members } satisfies MemberListResponse);
  });

  router.patch('/members/:userId', validate({ body: updateMemberRoleSchema }), async (req, res) => {
    const { role } = req.body as UpdateMemberRoleInput;
    await workspaces.changeRole(
      actorOf(getAuth(req).userId, res),
      String(req.params.userId),
      role as 'admin' | 'member' | 'viewer',
    );
    res.status(204).end();
  });

  router.delete('/members/:userId', async (req, res) => {
    await workspaces.removeMember(actorOf(getAuth(req).userId, res), String(req.params.userId));
    res.status(204).end();
  });
  router.use('/invitations', createWorkspaceInvitationsRouter(invitations));
  router.use('/projects', createProjectsRouter(tenantServices.projects));
  router.use('/projects/:projectId/tasks', createTasksRouter(tenantServices.tasks));
  router.use(
    '/projects/:projectId/tasks/:taskId/comments',
    createCommentsRouter(tenantServices.comments),
  );
  router.use('/labels', createLabelsRouter(tenantServices.labels));

  return router;
}
