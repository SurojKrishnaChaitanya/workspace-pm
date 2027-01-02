import type { BillingService } from './billing/service.js';
import type { OidcProvider } from './auth/oidc.js';
import { createWebhookRouter } from './billing/webhook.routes.js';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { AuthService } from './auth/auth.service.js';
import type { Env } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createHttpLogger } from './middleware/http-logger.js';
import { createLimiters } from './ratelimit/limiters.js';
import type { Limiters } from './ratelimit/limiters.js';
import type { Realtime } from './realtime/index.js';
import { createApiRouter } from './routes/index.js';
import type { TenantServices } from './tenant-services.js';
import type { InvitationService } from './workspaces/invitation.service.js';
import type { WorkspaceService } from './workspaces/workspace.service.js';

export interface AppDeps {
  env: Pick<Env, 'CLIENT_URL' | 'NODE_ENV'> & Partial<Pick<Env, 'TRUST_PROXY'>>;
  logger: Logger;
  checkDatabase: () => Promise<boolean>;
  authService: AuthService;
  workspaceService: WorkspaceService;
  invitationService: InvitationService;
  tenantServices: TenantServices;
  /** Live updates: the bus, the change announcer and the stream endpoint */
  realtime: Realtime;
  /** "Continue with Google". Without a provider the endpoints exist but say it is unavailable. */
  sso?: { provider: OidcProvider | null; secret: string };
  /** Plans and payments. Without it there is no billing page and no webhook route. */
  billingService?: BillingService;
  /** Shared rate limiters (backed by Redis when configured). Default: in-memory limiters. */
  limiters?: Limiters;
  /** Shortcut for tests: only change the per-IP limit on signup, login and friends */
  authRateLimit?: { windowMs: number; limit: number };
}

/**
 * Builds the Express app. Everything it needs is passed in, so tests can run it
 * without a real database or real environment variables.
 */
export function createApp({
  env,
  logger,
  checkDatabase,
  authService,
  workspaceService,
  invitationService,
  tenantServices,
  realtime,
  billingService,
  sso,
  authRateLimit,
  limiters = createLimiters({
    logger,
    settings: authRateLimit ? { auth: authRateLimit } : undefined,
  }),
}: AppDeps) {
  const app = express();

  // Behind a load balancer every request seems to come from the balancer. Tell Express how many
  // proxies to trust so req.ip is the real visitor; otherwise all visitors would share one limit.
  if (env.TRUST_PROXY) app.set('trust proxy', env.TRUST_PROXY);

  // Order matters: log first (so every request has an id), then headers, CORS, body parsing
  app.use(createHttpLogger(logger));
  app.use(helmet());
  app.use(cors({ origin: env.CLIENT_URL, credentials: true }));
  // The payment provider's webhook needs the raw bytes to check its signature, so it is mounted
  // BEFORE the JSON parser (which would consume the body) and outside the per-IP API limiter
  if (billingService) app.use('/api/webhooks', createWebhookRouter(billingService));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use(
    '/api',
    createApiRouter({
      checkDatabase,
      auth: { service: authService, env },
      limiters,
      workspaces: workspaceService,
      invitations: invitationService,
      tenantServices,
      realtime,
      billing: billingService,
      sso: {
        logger,
        clientUrl: env.CLIENT_URL,
        provider: sso?.provider ?? null,
        secret: sso?.secret ?? '',
      },
    }),
  );

  // These two must stay last
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
