import type { Role } from '@app/shared';
import { Schema, Types, model } from 'mongoose';
import type { Model } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { listRoutes, withSampleParams } from '../test/route-inventory.js';
import type { RouteInfo } from '../test/route-inventory.js';
import { createTenantRouter } from '../workspaces/workspace.routes.js';
import { runWithTenant } from './context.js';
import { tenantPlugin } from './tenant-plugin.js';

/**
 * THE ISOLATION GATE. If any test in this file fails, one workspace can reach another's data.
 * Do not "fix" it by editing the test: fix the code.
 *
 * It does not list routes by hand. It reads them from the real tenant router, so every route
 * added in later phases (projects, tasks, comments...) is checked automatically.
 */

const PASSWORD = 'correct horse battery';

describe('tenant isolation over HTTP', () => {
  let auth: ReturnType<typeof createTestAuth>;
  let server: TestServer;
  let routes: RouteInfo[];
  const people: Record<'ownerA' | 'ownerB' | 'outsider' | 'anonymous', TestClient> = {} as never;
  const insiders: Partial<Record<Role, TestClient>> = {};

  async function userWith(email: string) {
    const client = new TestClient(server.url);
    await client.post('/api/auth/signup', { name: email.split('@')[0], email, password: PASSWORD });
    const mail = auth.sent.findLast((m) => m.to === email && m.subject.includes('Verify'));
    if (!mail) throw new Error('no verification email');
    await client.post('/api/auth/verify-email', { token: tokenFromMail(mail) });
    return client;
  }

  beforeAll(async () => {
    auth = createTestAuth();
    server = await startTestServer(auth.app);

    people.ownerA = await userWith('owner-a@example.com');
    people.ownerB = await userWith('owner-b@example.com');
    people.outsider = await userWith('outsider@example.com'); // belongs to no workspace at all
    people.anonymous = new TestClient(server.url); // not logged in
    await people.ownerA.post('/api/workspaces', { name: 'Acme' });
    await people.ownerB.post('/api/workspaces', { name: 'Beta' });

    // One person for each non-owner role inside Acme
    for (const role of ['admin', 'member', 'viewer'] as const) {
      const email = `${role}@example.com`;
      const client = await userWith(email);
      const invite = await people.ownerA.post('/api/w/acme/invitations', { email, role });
      expect(invite.status).toBe(201);
      const mail = auth.sent.findLast((m) => m.to === email && m.subject.includes('invited you'));
      if (!mail) throw new Error('no invitation email');
      const accepted = await client.post('/api/invitations/accept', { token: tokenFromMail(mail) });
      expect(accepted.status).toBe(200);
      insiders[role] = client;
    }

    routes = listRoutes(
      createTenantRouter({
        auth: auth.service,
        workspaces: auth.workspaces,
        invitations: auth.invitations,
        tenantServices: auth.tenantServices,
        realtime: auth.realtime,
      }),
    );
  });
  afterAll(async () => {
    await server.close();
  });

  const request = (who: TestClient, route: RouteInfo, slug: string, extra: RequestInit = {}) =>
    // Raw fetch so we can add spoofing headers; cookies come from the TestClient
    fetch(`${server.url}/api/w/${slug}${withSampleParams(route.path === '/' ? '' : route.path)}`, {
      method: route.method,
      ...extra,
      headers: {
        'Content-Type': 'application/json',
        Cookie: ['th_access', 'th_refresh']
          .flatMap((name) => (who.cookie(name) ? [`${name}=${who.cookie(name)}`] : []))
          .join('; '),
        ...((extra.headers as Record<string, string> | undefined) ?? {}),
      },
      body: route.method === 'GET' || route.method === 'DELETE' ? undefined : (extra.body ?? '{}'),
    });

  /** What the client sees, without the per-request id. */
  const describeResponse = async (res: Response) => {
    // A live-update stream never ends: note that it started, then hang up
    if (res.headers.get('content-type')?.startsWith('text/event-stream')) {
      await res.body?.cancel();
      return { status: res.status, body: 'event-stream' };
    }
    const text = await res.text();
    return { status: res.status, body: text.replace(/"requestId":"[^"]*"/, '"requestId":"-"') };
  };

  it('found the routes to check (so the other tests cannot pass by checking nothing)', () => {
    const asText = routes.map((r) => `${r.method} ${r.path}`);

    expect(routes.length).toBeGreaterThanOrEqual(4);
    expect(asText).toContain('GET /');
    expect(asText).toContain('POST /invitations');
    expect(asText).toContain('DELETE /invitations/:invitationId');
  });

  it('never lets an anonymous visitor in (401), and says the same for a real and a made-up workspace', async () => {
    for (const route of routes) {
      const real = await describeResponse(await request(people.anonymous, route, 'acme'));
      const fake = await describeResponse(
        await request(people.anonymous, route, 'no-such-workspace'),
      );

      expect(real.status, `${route.method} ${route.path}`).toBe(401);
      expect(real, `${route.method} ${route.path}`).toEqual(fake);
    }
  });

  it.each([
    ['a user with no workspace', 'outsider'],
    ['an owner of a different workspace', 'ownerB'],
  ] as const)(
    'shows %s a 404 that is identical to "this workspace does not exist"',
    async (_name, who) => {
      for (const route of routes) {
        const real = await describeResponse(await request(people[who], route, 'acme'));
        const fake = await describeResponse(await request(people[who], route, 'no-such-workspace'));

        expect(real.status, `${route.method} ${route.path}`).toBe(404);
        expect(real, `${route.method} ${route.path}`).toEqual(fake);
      }
    },
  );

  it('ignores every way a client might claim another workspace', async () => {
    const acme = (await (await people.ownerA.get('/api/w/acme')).json()) as {
      workspace: { id: string };
    };
    const spoofs: RequestInit[] = [
      { headers: { 'x-tenant-id': acme.workspace.id } },
      { headers: { 'x-workspace': 'acme', 'x-workspace-id': acme.workspace.id } },
      { headers: { 'x-forwarded-host': 'acme.example.com', host: 'acme.example.com' } },
      {
        body: JSON.stringify({
          tenantId: acme.workspace.id,
          workspaceId: acme.workspace.id,
          slug: 'acme',
        }),
      },
    ];

    for (const route of routes) {
      for (const spoof of spoofs) {
        // Outsider asks for their own (non-existent) workspace while claiming Acme
        const res = await request(people.outsider, route, 'beta', spoof);
        expect(res.status, `${route.method} ${route.path}`).toBe(404);
        // ...and Beta's owner asks for Beta while claiming Acme: the claim must change nothing
        const plain = await describeResponse(await request(people.ownerB, route, 'beta'));
        const spoofed = await describeResponse(await request(people.ownerB, route, 'beta', spoof));
        expect(spoofed, `${route.method} ${route.path}`).toEqual(plain);
      }
    }
    // The same claims in the query string
    const viaQuery = await fetch(
      `${server.url}/api/w/acme?tenantId=${acme.workspace.id}&slug=acme`,
      { headers: { Cookie: `th_access=${people.ownerB.cookie('th_access')}` } },
    );
    expect(viaQuery.status).toBe(404);
  }, 30_000);

  it('lets every role of the workspace through the door (what each role may DO is checked per feature)', async () => {
    for (const [role, client] of Object.entries(insiders)) {
      const res = await client.get('/api/w/acme');
      const body = (await res.json()) as { role: string; workspace: { slug: string } };

      expect(res.status, role).toBe(200);
      expect(body.role).toBe(role);
      expect(body.workspace.slug).toBe('acme');
    }
  });

  it('keeps people out of each other workspaces in both directions, for every route', async () => {
    for (const route of routes) {
      for (const [who, slug] of [
        [people.ownerA, 'beta'],
        [people.ownerB, 'acme'],
        [insiders.admin as TestClient, 'beta'],
        [insiders.viewer as TestClient, 'beta'],
      ] as const) {
        const res = await request(who, route, slug);
        expect(res.status, `${route.method} /w/${slug}${route.path}`).toBe(404);
      }
    }
  });

  it('keeps the login token free of workspace and role claims', async () => {
    // The token only says WHO you are. Which workspace and role apply is looked up per request.
    const token = people.ownerA.cookie('th_access') ?? '';
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString(),
    ) as Record<string, unknown>;

    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'sub']);
  });
});

describe('tenant plugin under concurrency', () => {
  // DB-free, like the plugin unit tests: every operation fails at the driver after our hooks ran
  interface Fields {
    title?: string;
    tenantId?: unknown;
  }
  const schema = new Schema({ title: String }, { bufferCommands: false });
  schema.plugin(tenantPlugin);
  const Item: Model<Fields> = model<Fields>('IsolationConcurrencyItem', schema);

  const tenants = Array.from({ length: 8 }, () => new Types.ObjectId().toString());
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("never lets operations from interleaved requests pick up each other's workspace", async () => {
    const results = await Promise.all(
      Array.from({ length: 200 }, (_, i) => {
        const tenantId = tenants[i % tenants.length] as string;
        return runWithTenant({ tenantId, userId: 'u', role: 'member' }, async () => {
          await sleep(Math.random() * 15); // let other requests run in between
          const query = Item.find({ title: 'x' });
          await query.exec().catch(() => undefined);
          await sleep(Math.random() * 15);
          const update = Item.updateMany({}, { title: 'y' });
          await update.exec().catch(() => undefined);
          return {
            expected: tenantId,
            read: String(query.getFilter().tenantId),
            write: String(update.getFilter().tenantId),
          };
        });
      }),
    );

    for (const { expected, read, write } of results) {
      expect(read).toBe(expected);
      expect(write).toBe(expected);
    }
  });
});
