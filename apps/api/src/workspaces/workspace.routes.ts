import { createWorkspaceSchema } from '@app/shared';
import type { CreateWorkspaceInput, WorkspaceListResponse, WorkspaceMembership } from '@app/shared';
import { Router } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import { createAuthenticate, createRequireVerifiedEmail, getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { createResolveTenant, getResolvedWorkspace } from '../tenancy/resolve-tenant.js';
import type { WorkspaceService } from './workspace.service.js';
import { createWorkspaceInvitationsRouter } from './invitation.routes.js';
import type { InvitationService } from './invitation.service.js';

export interface WorkspaceRouterDeps {
  auth: Pick<AuthService, 'authenticate' | 'getUser'>;
  workspaces: WorkspaceService;
  invitations: InvitationService;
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
export function createTenantRouter({ auth, workspaces, invitations }: WorkspaceRouterDeps) {
  const router = Router({ mergeParams: true });

  router.use(createAuthenticate(auth), createResolveTenant(workspaces));

  router.get('/', (_req, res) => {
    res.json(getResolvedWorkspace(res) satisfies WorkspaceMembership);
  });
  router.use('/invitations', createWorkspaceInvitationsRouter(invitations));

  return router;
}
