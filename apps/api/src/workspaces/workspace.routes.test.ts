import type { ApiErrorBody, WorkspaceListResponse, WorkspaceMembership } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';

describe('workspace endpoints', () => {
  let auth: ReturnType<typeof createTestAuth>;
  let server: TestServer;

  beforeEach(async () => {
    // New workspaces start on Free, like the real store does
    auth = createTestAuth({ startPlan: 'free' });
    server = await startTestServer(auth.app);
  });
  afterEach(async () => {
    await server.close();
  });

  /** A signed-in browser for a new user, with a verified email unless told otherwise. */
  async function userWith(email: string, { verified = true } = {}) {
    const client = new TestClient(server.url);
    await client.post('/api/auth/signup', {
      name: email.split('@')[0],
      email,
      password: 'correct horse battery',
    });
    if (verified) {
      const mail = auth.sent.findLast((m) => m.to === email);
      if (!mail) throw new Error('no verification email');
      await client.post('/api/auth/verify-email', { token: tokenFromMail(mail) });
    }
    return client;
  }

  const create = (client: TestClient, name: string) => client.post('/api/workspaces', { name });
  const errorOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error;

  describe('POST /api/workspaces', () => {
    it('creates a workspace and makes the creator its owner', async () => {
      const asha = await userWith('asha@example.com');

      const res = await create(asha, 'Acme Inc');
      const body = (await res.json()) as WorkspaceMembership;

      expect(res.status).toBe(201);
      expect(body.role).toBe('owner');
      expect(body.workspace).toMatchObject({ name: 'Acme Inc', slug: 'acme-inc', plan: 'free' });
    });

    it('gives a second workspace with the same name a different address', async () => {
      const asha = await userWith('asha@example.com');
      const ravi = await userWith('ravi@example.com');

      const first = (await (await create(asha, 'Acme')).json()) as WorkspaceMembership;
      const second = (await (await create(ravi, 'Acme')).json()) as WorkspaceMembership;

      expect(first.workspace.slug).toBe('acme');
      expect(second.workspace.slug).toMatch(/^acme-[0-9a-f]{6}$/);
    });

    it('requires login', async () => {
      const res = await create(new TestClient(server.url), 'Acme');

      expect(res.status).toBe(401);
    });

    it('requires a verified email', async () => {
      const asha = await userWith('asha@example.com', { verified: false });

      const res = await create(asha, 'Acme');

      expect(res.status).toBe(403);
      expect((await errorOf(res)).code).toBe('FORBIDDEN');
    });

    it.each([[''], ['a'], ['   '], ['x'.repeat(61)]])('rejects the name %j', async (name) => {
      const asha = await userWith('asha@example.com');

      const res = await create(asha, name);

      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('VALIDATION_ERROR');
    });

    it('ignores a slug, owner or tenant id sent by the client', async () => {
      const asha = await userWith('asha@example.com');

      const res = await asha.post('/api/workspaces', {
        name: 'Acme',
        slug: 'admin',
        ownerId: 'someone-else',
        plan: 'enterprise',
      });
      const body = (await res.json()) as WorkspaceMembership;

      expect(res.status).toBe(201);
      expect(body.workspace.slug).toBe('acme');
      expect(body.workspace.plan).toBe('free');
    });
  });

  describe('GET /api/workspaces', () => {
    it('lists only the workspaces the user belongs to', async () => {
      const asha = await userWith('asha@example.com');
      const ravi = await userWith('ravi@example.com');
      await create(asha, 'Beta');
      await create(asha, 'Alpha');
      await create(ravi, 'Gamma');

      const body = (await (await asha.get('/api/workspaces')).json()) as WorkspaceListResponse;

      expect(body.workspaces.map((w) => w.workspace.name)).toEqual(['Alpha', 'Beta']);
      expect(body.workspaces.every((w) => w.role === 'owner')).toBe(true);
    });

    it('is empty for a new user, and needs login', async () => {
      const asha = await userWith('asha@example.com');

      expect(await (await asha.get('/api/workspaces')).json()).toEqual({ workspaces: [] });
      expect((await new TestClient(server.url).get('/api/workspaces')).status).toBe(401);
    });
  });

  describe('GET /api/w/:slug (tenant isolation at the door)', () => {
    it('lets a member in and tells them their role', async () => {
      const asha = await userWith('asha@example.com');
      await create(asha, 'Acme');

      const res = await asha.get('/api/w/acme');
      const body = (await res.json()) as WorkspaceMembership;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({ role: 'owner', workspace: { slug: 'acme' } });
    });

    it('requires login', async () => {
      const asha = await userWith('asha@example.com');
      await create(asha, 'Acme');

      expect((await new TestClient(server.url).get('/api/w/acme')).status).toBe(401);
    });

    it('answers 404, not 403, to someone who is not in the workspace', async () => {
      const asha = await userWith('asha@example.com');
      const ravi = await userWith('ravi@example.com');
      await create(asha, 'Acme');

      const res = await ravi.get('/api/w/acme');

      expect(res.status).toBe(404);
      expect((await errorOf(res)).code).toBe('NOT_FOUND');
    });

    it('makes a real workspace look the same as one that does not exist', async () => {
      const asha = await userWith('asha@example.com');
      const ravi = await userWith('ravi@example.com');
      await create(asha, 'Acme');

      const foreign = await ravi.get('/api/w/acme');
      const missing = await ravi.get('/api/w/does-not-exist');

      expect(foreign.status).toBe(missing.status);
      const strip = async (res: Response) => ({ ...(await errorOf(res)), requestId: undefined });
      expect(await strip(foreign)).toEqual(await strip(missing));
    });

    it('does not let a client pick a different workspace by header or query', async () => {
      const asha = await userWith('asha@example.com');
      const ravi = await userWith('ravi@example.com');
      await create(asha, 'Acme');
      await create(ravi, 'Beta');

      const res = await fetch(`${server.url}/api/w/beta?tenantId=acme`, {
        headers: {
          'x-tenant-id': 'acme',
          Cookie: `th_access=${asha.cookie('th_access')}`,
        },
      });

      expect(res.status).toBe(404); // asha is not in "beta", whatever she claims
    });
  });
});
