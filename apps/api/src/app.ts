import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Env } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createHttpLogger } from './middleware/http-logger.js';
import { createApiRouter } from './routes/index.js';
import cookieParser from 'cookie-parser';
import type { AuthService } from './auth/auth.service.js';
import type { WorkspaceService } from './workspaces/workspace.service.js';
import type { InvitationService } from './workspaces/invitation.service.js';
import type { TenantServices } from './tenant-services.js';

export interface AppDeps {
  env: Pick<Env, 'CLIENT_URL' | 'NODE_ENV'>;
  logger: Logger;
  checkDatabase: () => Promise<boolean>;
  authService: AuthService;
  /** Optional override of the login/signup attempt limit (tests use it) */
  authRateLimit?: { windowMs: number; limit: number };
  workspaceService: WorkspaceService;
  invitationService: InvitationService;
  tenantServices: TenantServices;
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
  authRateLimit,
  workspaceService,
  invitationService,
  tenantServices,
}: AppDeps) {
  const app = express();

  // Order matters: log first (so every request has an id), then headers, CORS, body parsing
  app.use(createHttpLogger(logger));
  app.use(helmet());
  app.use(cors({ origin: env.CLIENT_URL, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use(
    '/api',
    createApiRouter({
      checkDatabase,
      auth: { service: authService, env, rateLimit: authRateLimit },
      workspaces: workspaceService,
      invitations: invitationService,
      tenantServices,
    }),
  );

  // These two must stay last
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
