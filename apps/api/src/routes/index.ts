import { Router } from 'express';
import type { BillingService } from '../billing/service.js';
import { createSsoRouter } from '../auth/sso.routes.js';
import type { OidcProvider } from '../auth/oidc.js';
import type { Logger } from '../lib/logger.js';
import { createAuthRouter } from '../auth/auth.routes.js';
import type { AuthRouterDeps } from '../auth/auth.routes.js';
import { createTenantRouter, createWorkspaceRouter } from '../workspaces/workspace.routes.js';
import { createInvitationAcceptRouter } from '../workspaces/invitation.routes.js';
import type { Limiters } from '../ratelimit/limiters.js';
import type { Realtime } from '../realtime/index.js';
import type { TenantServices } from '../tenant-services.js';
import type { InvitationService } from '../workspaces/invitation.service.js';
import type { WorkspaceService } from '../workspaces/workspace.service.js';
import { createHealthRouter } from './health.routes.js';
import type { HealthDeps } from './health.routes.js';

export type ApiRouterDeps = HealthDeps & {
  auth: Omit<AuthRouterDeps, 'limiters'>;
  workspaces: WorkspaceService;
  invitations: InvitationService;
  tenantServices: TenantServices;
  realtime: Realtime;
  billing?: BillingService;
  sso: {
    provider: OidcProvider | null;
    secret: string;
    clientUrl: string;
    logger: Pick<Logger, 'warn' | 'info'>;
  };
  limiters: Limiters;
};

/** Everything mounted under /api. Later steps add auth, workspaces, projects and tasks here. */
export function createApiRouter(deps: ApiRouterDeps) {
  const router = Router();

  router.use(createHealthRouter(deps));
  // After health (never limited), before everything else: one counter per IP address
  router.use(deps.limiters.api);
  // Before /auth: its own paths, under /api/auth/sso
  router.use(
    '/auth/sso',
    createSsoRouter({
      provider: deps.sso.provider,
      service: deps.auth.service,
      env: {
        NODE_ENV: deps.auth.env.NODE_ENV,
        CLIENT_URL: deps.sso.clientUrl,
        JWT_ACCESS_SECRET: deps.sso.secret,
      },
      logger: deps.sso.logger,
      limiter: deps.limiters.auth,
    }),
  );
  router.use('/auth', createAuthRouter({ ...deps.auth, limiters: deps.limiters }));

  const workspaceDeps = {
    auth: deps.auth.service,
    workspaces: deps.workspaces,
    invitations: deps.invitations,
    tenantServices: deps.tenantServices,
    realtime: deps.realtime,
    billing: deps.billing,
    limiters: deps.limiters,
  };
  router.use('/workspaces', createWorkspaceRouter(workspaceDeps));
  router.use('/invitations', createInvitationAcceptRouter(workspaceDeps));
  // Everything inside one workspace lives under /api/w/<slug>/...
  router.use('/w/:slug', createTenantRouter(workspaceDeps));

  return router;
}
