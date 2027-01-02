import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose, { Schema } from 'mongoose';
import type { Model } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthRouter } from '../auth/auth.routes.js';
import { createAuthService } from '../auth/auth.service.js';
import type { Mail } from '../auth/mailer.js';
import { createMongoAuthStore, initAuthModels } from '../auth/mongo-store.js';
import { AuthTokenModel, SessionModel, UserModel } from '../auth/models.js';
import { createPasswordHasher } from '../auth/password.js';
import { NotFoundError } from '../lib/errors.js';
import { errorHandler } from '../middleware/error-handler.js';
import { TestClient, TEST_SECRET, tokenFromMail } from '../test/auth-helpers.js';
import { silentLogger, startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { InvitationModel } from '../workspaces/invitation-models.js';
import {
  createMongoInvitationStore,
  initInvitationModels,
} from '../workspaces/invitation-mongo-store.js';
import { createInvitationAcceptRouter } from '../workspaces/invitation.routes.js';
import { createMemoryBus } from '../realtime/bus.js';
import { createRealtime } from '../realtime/index.js';
import { createAuditService } from '../audit/service.js';
import { createMongoAuditStore } from '../audit/mongo-store.js';
import { createInvitationService } from '../workspaces/invitation.service.js';
import { createMongoWorkspaceStore, initWorkspaceModels } from '../workspaces/mongo-store.js';
import { MembershipModel, TenantModel } from '../workspaces/models.js';
import { createTenantRouter, createWorkspaceRouter } from '../workspaces/workspace.routes.js';
import { createMongoCommentStore } from '../comments/mongo-store.js';
import { createMongoLabelStore } from '../labels/mongo-store.js';
import { createMongoProjectStore } from '../projects/mongo-store.js';
import { createMongoTaskStore } from '../tasks/mongo-store.js';
import { createTenantServices } from '../tenant-services.js';
import { createWorkspaceService } from '../workspaces/workspace.service.js';
import { tenantPlugin } from './tenant-plugin.js';
import { runAsSystem } from './system.js';

/**
 * The whole stack against a REAL MongoDB: real stores, real transactions, real tenant plugin.
 * A small "probe" model, owned by a workspace, stands in for the Project and Task models that
 * Phase 2 adds. Skipped unless TEST_MONGODB_URI is set; the database name must contain "test"
 * because every collection used here is emptied first.
 */
const uri = process.env.TEST_MONGODB_URI;
const PASSWORD = 'correct horse battery';

interface ProbeFields {
  title?: string;
  tenantId?: unknown;
}
const probeSchema = new Schema({ title: String });
probeSchema.plugin(tenantPlugin);
const Probe: Model<ProbeFields> = mongoose.model<ProbeFields>('IsolationProbe', probeSchema);

describe.skipIf(!uri)('tenant isolation against a real MongoDB', () => {
  let server: TestServer;
  const sent: Mail[] = [];
  let alice: TestClient; // owner of Acme
  let bob: TestClient; // owner of Beta
  let acmeId: string;
  let betaId: string;

  beforeAll(async () => {
    await mongoose.connect(uri as string, { serverSelectionTimeoutMS: 10_000 });
    if (!mongoose.connection.name.toLowerCase().includes('test')) {
      await mongoose.disconnect();
      throw new Error(
        'Refusing to run: the database name must contain "test" (e.g. taskhive_test).',
      );
    }

    await initAuthModels();
    await initWorkspaceModels();
    await initInvitationModels();
    await Probe.init();
    await Promise.all([
      UserModel.deleteMany({}),
      SessionModel.deleteMany({}),
      AuthTokenModel.deleteMany({}),
      TenantModel.deleteMany({}),
      MembershipModel.deleteMany({}),
      InvitationModel.deleteMany({}),
    ]);
    await runAsSystem('test cleanup', async () => {
      await Probe.deleteMany({});
    });

    const env = {
      CLIENT_URL: 'http://localhost:5173',
      NODE_ENV: 'test' as const,
      JWT_ACCESS_SECRET: TEST_SECRET,
    };
    const mailer = {
      send(mail: Mail) {
        sent.push(mail);
        return Promise.resolve();
      },
    };
    const authService = createAuthService({
      store: createMongoAuthStore(),
      hasher: createPasswordHasher({ N: 2 ** 10, r: 8, p: 1 }),
      mailer,
      logger: silentLogger,
      env,
    });
    const audit = createAuditService({ store: createMongoAuditStore(), logger: silentLogger });
    const workspaceStore = createMongoWorkspaceStore();
    const workspaces = createWorkspaceService({
      store: workspaceStore,
      auth: authService,
      audit,
    });
    const invitations = createInvitationService({
      invitations: createMongoInvitationStore(),
      workspaces: workspaceStore,
      auth: authService,
      mailer,
      audit,
      env,
    });
    const tenantServices = createTenantServices({
      projects: createMongoProjectStore(),
      tasks: createMongoTaskStore(),
      labels: createMongoLabelStore(),
      comments: createMongoCommentStore(),
      audit,
      workspaces: workspaceStore,
    });
    const realtime = createRealtime({
      bus: createMemoryBus(),
      auth: authService,
      workspaces,
    });
    const deps = { auth: authService, workspaces, invitations, tenantServices, realtime };

    // The real routers, plus four routes on a workspace-owned model
    const tenant = createTenantRouter(deps);
    tenant.get('/probes', async (_req, res) => {
      res.json((await Probe.find().lean()).map((p) => p.title));
    });
    tenant.post('/probes', async (req, res) => {
      // On purpose passes whatever the client sent, including tenantId
      const probe = await Probe.create(req.body as ProbeFields);
      res.status(201).json({ id: String(probe._id) });
    });
    tenant.get('/probes/:id', async (req, res) => {
      const probe = await Probe.findById(req.params.id).lean();
      if (!probe) throw new NotFoundError('Probe not found');
      res.json({ title: probe.title });
    });
    tenant.delete('/probes/:id', async (req, res) => {
      const result = await Probe.deleteOne({ _id: req.params.id });
      if (result.deletedCount === 0) throw new NotFoundError('Probe not found');
      res.status(204).end();
    });
    tenant.get('/stats', async (_req, res) => {
      const [row] = await Probe.aggregate<{ n: number }>([
        { $group: { _id: null, n: { $sum: 1 } } },
      ]);
      res.json({ count: row?.n ?? 0, counted: await Probe.countDocuments() });
    });

    const app = express();
    app.use(express.json(), cookieParser());
    app.use('/api/auth', createAuthRouter({ service: authService, env }));
    app.use('/api/workspaces', createWorkspaceRouter(deps));
    app.use('/api/invitations', createInvitationAcceptRouter(deps));
    app.use('/api/w/:slug', tenant);
    app.use(errorHandler);
    server = await startTestServer(app);

    const signUp = async (email: string) => {
      const client = new TestClient(server.url);
      await client.post('/api/auth/signup', {
        name: email.split('@')[0],
        email,
        password: PASSWORD,
      });
      const mail = sent.findLast((m) => m.to === email && m.subject.includes('Verify'));
      if (!mail) throw new Error('no verification email');
      await client.post('/api/auth/verify-email', { token: tokenFromMail(mail) });
      return client;
    };
    alice = await signUp('alice@example.com');
    bob = await signUp('bob@example.com');
    acmeId = (
      (await (await alice.post('/api/workspaces', { name: 'Acme' })).json()) as {
        workspace: { id: string };
      }
    ).workspace.id;
    betaId = (
      (await (await bob.post('/api/workspaces', { name: 'Beta' })).json()) as {
        workspace: { id: string };
      }
    ).workspace.id;
  });

  afterAll(async () => {
    await server?.close();
    await mongoose.disconnect();
  });

  const createProbe = async (client: TestClient, slug: string, body: object) => {
    const res = await client.post(`/api/w/${slug}/probes`, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  it('stamps the right workspace on new records, whatever the client claims', async () => {
    // Alice, working in Acme, claims the record belongs to Beta
    const id = await createProbe(alice, 'acme', { title: 'alice-1', tenantId: betaId });

    const stored = await runAsSystem('test check', async () => await Probe.findById(id).lean());
    expect(String(stored?.tenantId)).toBe(acmeId);
  });

  it('lists only the current workspace', async () => {
    await createProbe(alice, 'acme', { title: 'alice-2' });
    await createProbe(bob, 'beta', { title: 'bob-1' });

    const aliceSees = (await (await alice.get('/api/w/acme/probes')).json()) as string[];
    const bobSees = (await (await bob.get('/api/w/beta/probes')).json()) as string[];

    expect(aliceSees.sort()).toEqual(['alice-1', 'alice-2']);
    expect(bobSees).toEqual(['bob-1']);
  });

  it("cannot read, delete or count another workspace's records", async () => {
    const bobsId = await createProbe(bob, 'beta', { title: 'bob-secret' });

    // Through Alice's own workspace: the record does not exist there
    expect((await alice.get(`/api/w/acme/probes/${bobsId}`)).status).toBe(404);
    expect((await alice.send('DELETE', `/api/w/acme/probes/${bobsId}`)).status).toBe(404);
    // Through Bob's workspace: Alice is not a member
    expect((await alice.get(`/api/w/beta/probes/${bobsId}`)).status).toBe(404);
    expect((await alice.send('DELETE', `/api/w/beta/probes/${bobsId}`)).status).toBe(404);

    // Still there for Bob
    expect((await bob.get(`/api/w/beta/probes/${bobsId}`)).status).toBe(200);

    // Counting and aggregating are scoped as well
    const stats = (await (await alice.get('/api/w/acme/stats')).json()) as {
      count: number;
      counted: number;
    };
    expect(stats).toEqual({ count: 2, counted: 2 });
  });

  it('fails closed: with no workspace in scope the model refuses, instead of returning everything', async () => {
    await expect(Probe.find().exec()).rejects.toThrow(/workspace/i);
    await expect(Probe.countDocuments().exec()).rejects.toThrow(/workspace/i);
  });

  it('keeps simultaneous requests from two workspaces apart', async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        i % 2 === 0
          ? alice.get('/api/w/acme/probes').then((r) => r.json() as Promise<string[]>)
          : bob.get('/api/w/beta/probes').then((r) => r.json() as Promise<string[]>),
      ),
    );

    results.forEach((titles, i) => {
      const expectedPrefix = i % 2 === 0 ? 'alice' : 'bob';
      expect(titles.length).toBeGreaterThan(0);
      expect(titles.every((t) => t.startsWith(expectedPrefix))).toBe(true);
    });
  });
});
