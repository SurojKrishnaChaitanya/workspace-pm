import { createApp } from './app.js';
import { createGoogleProvider } from './auth/oidc.js';
import { createMongoBillingStore, initBillingModels } from './billing/mongo-store.js';
import { createBillingService } from './billing/service.js';
import { createRazorpayProvider } from './billing/razorpay-provider.js';
import { createStripeProvider } from './billing/stripe-provider.js';
import { createAuthService } from './auth/auth.service.js';
import { createMailTransport } from './auth/mail-provider.js';
import { createMongoAuthStore, initAuthModels } from './auth/mongo-store.js';
import { createPasswordHasher } from './auth/password.js';
import { loadEnv } from './config/env.js';
import { connectMongo, disconnectMongo, pingMongo } from './db/mongo.js';
import { createJobHandlers, createQueuedMailer } from './jobs/email-job.js';
import { createMongoJobQueue, initJobModels } from './jobs/mongo-queue.js';
import { startWorker } from './jobs/worker.js';
import { createLogger } from './lib/logger.js';
import { createLimiters } from './ratelimit/limiters.js';
import { createMemoryBus } from './realtime/bus.js';
import { createRealtime } from './realtime/index.js';
import { createRedisBus } from './realtime/redis-bus.js';
import { createRedisClient, waitForRedis } from './ratelimit/redis.js';
import {
  createMongoInvitationStore,
  initInvitationModels,
} from './workspaces/invitation-mongo-store.js';
import { createInvitationService } from './workspaces/invitation.service.js';
import { createMongoWorkspaceStore, initWorkspaceModels } from './workspaces/mongo-store.js';
import { createAuditService } from './audit/service.js';
import { createMongoAuditStore, initAuditModels } from './audit/mongo-store.js';
import { createMongoCommentStore, initCommentModels } from './comments/mongo-store.js';
import { createMongoLabelStore, initLabelModels } from './labels/mongo-store.js';
import { createMongoProjectStore, initProjectModels } from './projects/mongo-store.js';
import { createMongoTaskStore, initTaskModels } from './tasks/mongo-store.js';
import { createTenantServices } from './tenant-services.js';
import { createWorkspaceService } from './workspaces/workspace.service.js';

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
  await initProjectModels();
  await initTaskModels();
  await initLabelModels();
  await initCommentModels();
  await initInvitationModels();
  await initJobModels();
  await initAuditModels();
  await initBillingModels();

  // Shared rate limits: counted in Redis when there is one, so every server enforces the same
  // limits; otherwise (development) each server counts in its own memory
  const redis = env.REDIS_URL ? createRedisClient(env.REDIS_URL, logger) : undefined;
  if (redis) await waitForRedis(redis);
  if (!redis && env.NODE_ENV === 'production') {
    logger.warn('REDIS_URL is not set: rate limits are per server, not shared between servers');
  }
  const limiters = createLimiters({ redis, logger });

  // Services never send email themselves: they file it as a job, and the worker delivers it
  const jobQueue = createMongoJobQueue();
  const mailer = createQueuedMailer(jobQueue);
  const worker = env.RUN_WORKER
    ? startWorker({
        queue: jobQueue,
        handlers: createJobHandlers(createMailTransport(env, logger)),
        logger,
      })
    : undefined;

  const authService = createAuthService({
    store: createMongoAuthStore(),
    hasher: createPasswordHasher(),
    mailer,
    logger,
    env,
  });

  // One audit service for everything: workspace, invitation and the project/task/label/comment services
  const audit = createAuditService({ store: createMongoAuditStore(), logger });

  const workspaceStore = createMongoWorkspaceStore();
  const workspaceService = createWorkspaceService({
    store: workspaceStore,
    auth: authService,
    audit,
  });
  const invitationStore = createMongoInvitationStore();
  const invitationService = createInvitationService({
    invitations: invitationStore,
    workspaces: workspaceStore,
    auth: authService,
    mailer,
    audit,
    env,
  });

  const projectStore = createMongoProjectStore();
  const tenantServices = createTenantServices({
    projects: projectStore,
    tasks: createMongoTaskStore(),
    labels: createMongoLabelStore(),
    comments: createMongoCommentStore(),
    audit,
    workspaces: workspaceStore,
  });

  // Live updates: through Redis when there is one (so every server tells every browser),
  // otherwise within this one server
  const realtime = createRealtime({
    bus:
      redis && env.REDIS_URL
        ? createRedisBus({ publisher: redis, url: env.REDIS_URL, logger })
        : createMemoryBus(),
    auth: authService,
    workspaces: workspaceService,
  });

  // Paid plans: only when all three Stripe settings are present (the env check guarantees that)
  const billingProvider =
    env.RAZORPAY_KEY_ID &&
    env.RAZORPAY_KEY_SECRET &&
    env.RAZORPAY_WEBHOOK_SECRET &&
    env.RAZORPAY_PLAN_PRO
      ? createRazorpayProvider({
          keyId: env.RAZORPAY_KEY_ID,
          keySecret: env.RAZORPAY_KEY_SECRET,
          webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
          planId: env.RAZORPAY_PLAN_PRO,
        })
      : env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_PRO
        ? createStripeProvider({
            secretKey: env.STRIPE_SECRET_KEY,
            webhookSecret: env.STRIPE_WEBHOOK_SECRET,
            priceId: env.STRIPE_PRICE_PRO,
          })
        : null;
  if (env.NODE_ENV === 'production' && env.RAZORPAY_KEY_ID?.startsWith('rzp_test_')) {
    logger.warn('Billing uses a Razorpay TEST key in production: no real payments will happen');
  }
  if (env.NODE_ENV === 'production' && env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) {
    logger.warn('Billing uses a Stripe TEST key in production: no real payments will happen');
  }
  if (!billingProvider)
    logger.info('Stripe is not configured: every workspace stays on the Free plan');
  const billingService = createBillingService({
    store: createMongoBillingStore(),
    provider: billingProvider,
    workspaces: workspaceStore,
    projects: projectStore,
    invitations: invitationStore,
    auth: authService,
    bus: realtime.bus,
    logger,
    env,
  });

  const googleProvider =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? createGoogleProvider({
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
        })
      : null;

  const app = createApp({
    env,
    logger,
    checkDatabase: pingMongo,
    authService,
    workspaceService,
    invitationService,
    tenantServices,
    realtime,
    billingService,
    sso: { provider: googleProvider, secret: env.JWT_ACCESS_SECRET },
    limiters,
  });

  const server = app.listen(env.PORT, () => {
    logger.info(`API listening on http://localhost:${env.PORT}`);
  });

  // Stop accepting requests, let in-flight ones finish, then close the database
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    // Open live-update streams would keep the server from ever finishing
    realtime.closeStreams();
    void realtime.bus.close();
    server.close(() => {
      // Let a job that is mid-send finish before the database goes away
      void (worker?.stop() ?? Promise.resolve())
        .then(() => redis?.quit())
        .then(() => disconnectMongo())
        .catch(() => undefined)
        .finally(() => process.exit(0));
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
