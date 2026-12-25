import { Router } from 'express';
import { createHealthRouter } from './health.routes.js';
import type { HealthDeps } from './health.routes.js';
import { createAuthRouter } from '../auth/auth.routes.js';
import type { AuthRouterDeps } from '../auth/auth.routes.js';
import { createTenantRouter, createWorkspaceRouter } from '../workspaces/workspace.routes.js';
import type { WorkspaceService } from '../workspaces/workspace.service.js';
import { createInvitationAcceptRouter } from '../workspaces/invitation.routes.js';
import type { InvitationService } from '../workspaces/invitation.service.js';
import type { TenantServices } from '../tenant-services.js';

export type ApiRouterDeps = HealthDeps & {
  auth: AuthRouterDeps;
  workspaces: WorkspaceService;
  invitations: InvitationService;
  tenantServices: TenantServices;
};

/** Everything mounted under /api. Later steps add auth, workspaces, projects and tasks here. */
export function createApiRouter(deps: ApiRouterDeps) {
  const router = Router();

  router.use(createHealthRouter(deps));
  router.use('/auth', createAuthRouter(deps.auth));
  const workspaceDeps = {
    auth: deps.auth.service,
    workspaces: deps.workspaces,
    invitations: deps.invitations,
    tenantServices: deps.tenantServices,
  };
  router.use('/workspaces', createWorkspaceRouter(workspaceDeps));
  router.use('/invitations', createInvitationAcceptRouter(workspaceDeps));
  // Everything inside one workspace lives under /api/w/<slug>/...
  router.use('/w/:slug', createTenantRouter(workspaceDeps));

  return router;
}
