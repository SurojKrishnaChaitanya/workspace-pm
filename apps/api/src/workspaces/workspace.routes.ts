import { createAuditRouter } from '../audit/audit.routes.js';
import { createBillingRouter } from '../billing/billing.routes.js';
import type { BillingService } from '../billing/service.js';
import { createWorkspaceSchema, renameWorkspaceSchema, updateMemberRoleSchema } from '@app/shared';
import type {
  CreateWorkspaceInput,
  MemberListResponse,
  UpdateMemberRoleInput,
  WorkspaceListResponse,
  WorkspaceMembership,
} from '@app/shared';
import { Router } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import { createAuthenticate, createRequireVerifiedEmail, getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../tenancy/require-permission.js';
import { createResolveTenant, getResolvedWorkspace } from '../tenancy/resolve-tenant.js';
import { actorOf } from './actor.js';
import { createProjectsRouter } from '../projects/project.routes.js';
import type { TenantServices } from '../tenant-services.js';
import { createCommentsRouter } from '../comments/comment.routes.js';
import { createLabelsRouter } from '../labels/label.routes.js';
import { createTasksRouter } from '../tasks/task.routes.js';
import { createWorkspaceInvitationsRouter } from './invitation.routes.js';
import type { Limiters } from '../ratelimit/limiters.js';
import type { Realtime } from '../realtime/index.js';
import type { InvitationService } from './invitation.service.js';
import type { WorkspaceService } from './workspace.service.js';

export interface WorkspaceRouterDeps {
  auth: Pick<AuthService, 'authenticate' | 'getUser'>;
  workspaces: WorkspaceService;
  invitations: InvitationService;
  tenantServices: TenantServices;
  realtime: Realtime;
  /** Plans and payments. Optional so older tests that never touch billing keep working. */
  billing?: BillingService;
  /** Throttles actions that send email to strangers; omitted in tests that do not need it */
  limiters?: Partial<Pick<Limiters, 'invitations' | 'billingSessions'>>;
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
  realtime,
  billing,
  limiters,
}: WorkspaceRouterDeps) {
  const router = Router({ mergeParams: true });

  router.use(createAuthenticate(auth), createResolveTenant(workspaces));
  // Tell everyone watching the workspace when a request that changes something succeeds
  router.use(realtime.publishChanges);
  router.use('/events', realtime.streamRouter);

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

  router.use('/invitations', createWorkspaceInvitationsRouter(invitations, limiters?.invitations));
  router.use('/projects', createProjectsRouter(tenantServices.projects));
  router.use('/projects/:projectId/tasks', createTasksRouter(tenantServices.tasks));
  router.use(
    '/projects/:projectId/tasks/:taskId/comments',
    createCommentsRouter(tenantServices.comments),
  );
  router.use('/labels', createLabelsRouter(tenantServices.labels));
  router.use('/audit', createAuditRouter(tenantServices.audit));
  if (billing) router.use('/billing', createBillingRouter(billing, limiters?.billingSessions));

  return router;
}
