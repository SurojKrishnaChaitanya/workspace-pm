import mongoose from 'mongoose';
import { createAuthService } from '../auth/auth.service.js';
import { createMongoAuthStore, initAuthModels } from '../auth/mongo-store.js';
import { AuthTokenModel, SessionModel, UserModel } from '../auth/models.js';
import { createPasswordHasher } from '../auth/password.js';
import { createAuditService } from '../audit/service.js';
import { createMongoAuditStore, initAuditModels } from '../audit/mongo-store.js';
import { AuditEventModel } from '../audit/models.js';
import { createMongoCommentStore, initCommentModels } from '../comments/mongo-store.js';
import { CommentModel } from '../comments/models.js';
import { loadEnv } from '../config/env.js';
import { connectMongo, disconnectMongo } from '../db/mongo.js';
import { createMongoLabelStore, initLabelModels } from '../labels/mongo-store.js';
import { LabelModel } from '../labels/models.js';
import { createLogger } from '../lib/logger.js';
import { createMongoProjectStore, initProjectModels } from '../projects/mongo-store.js';
import { ProjectModel } from '../projects/models.js';
import { createMongoTaskStore, initTaskModels } from '../tasks/mongo-store.js';
import { TaskModel } from '../tasks/models.js';
import { runAsSystem } from '../tenancy/system.js';
import { createTenantServices } from '../tenant-services.js';
import { InvitationModel } from '../workspaces/invitation-models.js';
import {
  createMongoInvitationStore,
  initInvitationModels,
} from '../workspaces/invitation-mongo-store.js';
import { createInvitationService } from '../workspaces/invitation.service.js';
import { MembershipModel, TenantModel } from '../workspaces/models.js';
import { createMongoWorkspaceStore, initWorkspaceModels } from '../workspaces/mongo-store.js';
import { createWorkspaceService } from '../workspaces/workspace.service.js';
import {
  DEMO_PASSWORD,
  DEMO_PEOPLE,
  DEMO_WORKSPACE_SLUG,
  createCapturingMailer,
  seedDemoWorkspace,
} from './seed-data.js';

/**
 * Fills the database named in MONGODB_URI with demo data.
 *
 *   npm run seed -w @app/api -- --yes            first time
 *   npm run seed -w @app/api -- --yes --reset    wipe the demo workspace and demo users, then refill
 *
 * It only ever touches the "demo" workspace and the demo-*@example.com accounts.
 * The demo password is public, so do not point this at a database real people use.
 */
const args = new Set(process.argv.slice(2));
const confirmed = args.has('--yes') || process.env.SEED_CONFIRM === 'yes';
const reset = args.has('--reset');

const env = loadEnv();
const logger = createLogger(env);

async function removeDemoData(): Promise<void> {
  const emails = DEMO_PEOPLE.map((p) => p.email);

  // Crosses workspaces on purpose: this one script wipes the demo workspace across every collection
  await runAsSystem('seed --reset: delete the demo workspace and the demo accounts', async () => {
    const tenant = await TenantModel.findOne({ slug: DEMO_WORKSPACE_SLUG }).lean();
    if (tenant) {
      const tenantId = tenant._id;
      await AuditEventModel.deleteMany({ tenantId });
      await CommentModel.deleteMany({ tenantId });
      await TaskModel.deleteMany({ tenantId });
      await ProjectModel.deleteMany({ tenantId });
      await LabelModel.deleteMany({ tenantId });
      await InvitationModel.deleteMany({ tenantId });
      await MembershipModel.deleteMany({ tenantId });
      await TenantModel.deleteOne({ _id: tenantId });
    }

    const users = await UserModel.find({ email: { $in: emails } })
      .select('_id')
      .lean();
    const userIds = users.map((u) => u._id);
    await SessionModel.deleteMany({ userId: { $in: userIds } });
    await AuthTokenModel.deleteMany({ userId: { $in: userIds } });
    await UserModel.deleteMany({ _id: { $in: userIds } });
  });
}

async function demoDataExists(): Promise<boolean> {
  const emails = DEMO_PEOPLE.map((p) => p.email);
  return runAsSystem('seed: check whether the demo data already exists', async () => {
    const tenant = await TenantModel.exists({ slug: DEMO_WORKSPACE_SLUG });
    const user = await UserModel.exists({ email: { $in: emails } });
    return Boolean(tenant ?? user);
  });
}

async function main(): Promise<void> {
  await connectMongo(env.MONGODB_URI, logger);
  const database = mongoose.connection.name;

  console.log(`\nTarget database: "${database}"`);
  if (!confirmed) {
    console.log(
      'Nothing was changed. This adds demo accounts with a PUBLIC password to that database.\n' +
        'If that is the database you want, run again with --yes (add --reset to replace old demo data).',
    );
    return;
  }

  await initAuthModels();
  await initWorkspaceModels();
  await initProjectModels();
  await initTaskModels();
  await initLabelModels();
  await initCommentModels();
  await initInvitationModels();
  await initAuditModels();

  if (reset) {
    await removeDemoData();
    console.log('Old demo data removed.');
  } else if (await demoDataExists()) {
    console.error(
      'Demo data already exists in this database. Run again with --reset to replace it.',
    );
    process.exitCode = 1;
    return;
  }

  const mailer = createCapturingMailer();
  const auth = createAuthService({
    store: createMongoAuthStore(),
    hasher: createPasswordHasher(),
    mailer,
    logger,
    env,
  });
  const audit = createAuditService({ store: createMongoAuditStore(), logger });
  const workspaceStore = createMongoWorkspaceStore();
  const workspaces = createWorkspaceService({ store: workspaceStore, auth, audit });
  const invitations = createInvitationService({
    invitations: createMongoInvitationStore(),
    workspaces: workspaceStore,
    auth,
    mailer,
    audit,
    env,
  });
  const services = createTenantServices({
    projects: createMongoProjectStore(),
    tasks: createMongoTaskStore(),
    labels: createMongoLabelStore(),
    comments: createMongoCommentStore(),
    audit,
    workspaces: workspaceStore,
  });

  const result = await seedDemoWorkspace({ auth, workspaces, invitations, services, mailer });

  console.log(
    `\nSeeded workspace "${result.slug}": ${result.projects} projects, ${result.tasks} tasks, ` +
      `${result.comments} comments, ${result.labels} labels.\n\nSign in at ${env.CLIENT_URL} with:`,
  );
  for (const person of DEMO_PEOPLE) {
    console.log(`  ${person.role.padEnd(7)} ${person.email}`);
  }
  console.log(`  password for all: ${DEMO_PASSWORD}\n`);
}

main()
  .catch((err: unknown) => {
    logger.error({ err }, 'Seeding failed');
    process.exitCode = 1;
  })
  .finally(() => disconnectMongo());
