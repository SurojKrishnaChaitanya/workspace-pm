import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { connectMongo, disconnectMongo, pingMongo } from './db/mongo.js';
import { createLogger } from './lib/logger.js';
import { createAuthService } from './auth/auth.service.js';
import { createConsoleMailer } from './auth/mailer.js';
import { createMongoAuthStore, initAuthModels } from './auth/mongo-store.js';
import { createPasswordHasher } from './auth/password.js';
import { createMongoWorkspaceStore, initWorkspaceModels } from './workspaces/mongo-store.js';
import { createWorkspaceService } from './workspaces/workspace.service.js';
import {
  createMongoInvitationStore,
  initInvitationModels,
} from './workspaces/invitation-mongo-store.js';
import { createInvitationService } from './workspaces/invitation.service.js';
import { createMongoProjectStore, initProjectModels } from './projects/mongo-store.js';
import { createMongoTaskStore, initTaskModels } from './tasks/mongo-store.js';
import { createMongoCommentStore, initCommentModels } from './comments/mongo-store.js';
import { createMongoLabelStore, initLabelModels } from './labels/mongo-store.js';
import { createTenantServices } from './tenant-services.js';

const env = loadEnv();
const logger = createLogger(env);

async function main() {
  try {
    await connectMongo(env.MONGODB_URI, logger);
  } catch (err) {
    logger.fatal(
      { err },
      'Could not connect to MongoDB. Check MONGODB_URI (user, password, host), that your ' +
        'current IP address is allowed under Network Access in Atlas, and that the cluster is active.',
    );
    process.exit(1);
  }

  // Create the collections and indexes (unique email etc.) before accepting requests
  await initAuthModels();
  await initWorkspaceModels();
  await initInvitationModels();
  await initProjectModels();
  await initTaskModels();
  await initLabelModels();
  await initCommentModels();

  // pull the mailer out so both services share it:
  const mailer = createConsoleMailer(logger, { includeBody: env.NODE_ENV !== 'production' });

  const authService = createAuthService({
    store: createMongoAuthStore(),
    hasher: createPasswordHasher(),
    mailer,
    logger,
    env,
  });

  const workspaceStore = createMongoWorkspaceStore();
  const workspaceService = createWorkspaceService({ store: workspaceStore, auth: authService });
  const invitationService = createInvitationService({
    invitations: createMongoInvitationStore(),
    workspaces: workspaceStore,
    auth: authService,
    mailer,
    env,
  });

  const tenantServices = createTenantServices({
    projects: createMongoProjectStore(),
    tasks: createMongoTaskStore(),
    labels: createMongoLabelStore(),
    comments: createMongoCommentStore(),
    workspaces: workspaceStore,
  });

  const app = createApp({
    env,
    logger,
    checkDatabase: pingMongo,
    authService,
    workspaceService,
    invitationService,
    tenantServices,
  });

  const server = app.listen(env.PORT, () => {
    logger.info(`API listening on http://localhost:${env.PORT}`);
  });

  // Stop accepting requests, let in-flight ones finish, then close the database
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    server.close(() => {
      void disconnectMongo().finally(() => process.exit(0));
    });
    // If something hangs, do not wait forever
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});

void main();
