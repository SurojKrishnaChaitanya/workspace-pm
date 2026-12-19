import express from 'express';
import type { ApiErrorBody } from '@app/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorHandler } from '../middleware/error-handler.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { getContext } from './context.js';
import { createResolveTenant } from './resolve-tenant.js';

// Workspace "acme" exists for user-1 (owner) only; "beta" exists for user-2 (viewer) only.
const memberships: Record<string, Record<string, 'owner' | 'viewer'>> = {
  acme: { 'user-1': 'owner' },
  beta: { 'user-2': 'viewer' },
};
const service = {
  resolve(userId: string, slug: string) {
    const role = memberships[slug]?.[userId];
    return Promise.resolve(
      role
        ? { workspace: { id: `tenant-${slug}`, name: slug, slug, plan: 'free' as const }, role }
        : null,
    );
  },
};

describe('resolveTenant', () => {
  let server: TestServer;

  beforeAll(async () => {
    const app = express();
    // Stand-in for `authenticate`: the user id comes from a header here
    app.use('/w/:slug', (req, _res, next) => {
      req.auth = { userId: String(req.headers['x-user']) };
      next();
    });
    app.use('/w/:slug', createResolveTenant(service));
    app.get('/w/:slug/context', async (_req, res) => {
      const before = getContext();
      // Wait a little so concurrent requests interleave, then read the context again
      await new Promise((resolve) => setTimeout(resolve, 20));
      res.json({ before, after: getContext() });
    });
    app.use(errorHandler);
    server = await startTestServer(app);
  });
  afterAll(async () => {
    await server.close();
  });

  const get = (path: string, user: string) =>
    fetch(`${server.url}${path}`, { headers: { 'x-user': user } });

  it('puts the request inside the workspace, with the right user and role', async () => {
    const res = await get('/w/acme/context', 'user-1');
    const body = (await res.json()) as { before: unknown; after: unknown };

    expect(res.status).toBe(200);
    const expected = { kind: 'tenant', tenantId: 'tenant-acme', userId: 'user-1', role: 'owner' };
    expect(body.before).toEqual(expected);
    expect(body.after).toEqual(expected); // still there after an await
  });

  it('answers 404 for a workspace that does not exist', async () => {
    const res = await get('/w/ghost/context', 'user-1');
    const body = (await res.json()) as ApiErrorBody;

    expect(res.status).toBe(404);
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('answers exactly the same 404 for a workspace the user is not a member of', async () => {
    const missing = await get('/w/ghost/context', 'user-1');
    const foreign = await get('/w/beta/context', 'user-1'); // beta exists, but user-1 is not in it

    expect(foreign.status).toBe(404);
    const strip = (body: ApiErrorBody) => ({ ...body.error, requestId: undefined });
    expect(strip((await foreign.json()) as ApiErrorBody)).toEqual(
      strip((await missing.json()) as ApiErrorBody),
    );
  });

  it('keeps simultaneous requests for different workspaces apart', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => {
        const [slug, user] = i % 2 === 0 ? ['acme', 'user-1'] : ['beta', 'user-2'];
        return get(`/w/${slug}/context`, user as string).then(
          (res) =>
            res.json() as Promise<{ before: { tenantId: string }; after: { tenantId: string } }>,
        );
      }),
    );

    results.forEach((body, i) => {
      const expected = i % 2 === 0 ? 'tenant-acme' : 'tenant-beta';
      expect(body.before.tenantId).toBe(expected);
      expect(body.after.tenantId).toBe(expected);
    });
  });

  it('leaves no workspace behind once the request is over', () => {
    expect(getContext()).toBeUndefined();
  });
});
