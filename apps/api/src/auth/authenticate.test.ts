import type { ApiErrorBody } from '@app/shared';
import cookieParser from 'cookie-parser';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorHandler, notFoundHandler } from '../middleware/error-handler.js';
import { createHttpLogger } from '../middleware/http-logger.js';
import { TestClient, createTestAuth } from '../test/auth-helpers.js';
import { silentLogger, startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { createAuthenticate, createRequireVerifiedEmail, getAuth } from './authenticate.js';
import { ACCESS_COOKIE } from './constants.js';

describe('authenticate and requireVerifiedEmail middleware', () => {
  const auth = createTestAuth();
  let server: TestServer;

  beforeAll(async () => {
    const authenticate = createAuthenticate(auth.service);
    const requireVerifiedEmail = createRequireVerifiedEmail(auth.service);

    const app = express();
    app.use(createHttpLogger(silentLogger));
    app.use(cookieParser());
    app.get('/private', authenticate, (req, res) => {
      res.json({ userId: getAuth(req).userId });
    });
    app.get('/verified-only', authenticate, requireVerifiedEmail, (_req, res) => {
      res.json({ ok: true });
    });
    app.use(notFoundHandler);
    app.use(errorHandler);

    server = await startTestServer(app);
  });
  afterAll(async () => {
    await server.close();
  });

  async function loggedInClient(email: string) {
    const session = await auth.service.signup(
      { name: 'Asha', email, password: 'correct horse battery' },
      {},
    );
    const client = new TestClient(server.url);
    client.setCookie(ACCESS_COOKIE, session.accessToken);
    return { client, userId: session.user.id };
  }

  it('lets a logged-in user through and exposes who they are', async () => {
    const { client, userId } = await loggedInClient('a@example.com');
    const res = await client.get('/private');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userId });
  });

  it('blocks a request without a valid cookie', async () => {
    const anonymous = new TestClient(server.url);
    const forged = new TestClient(server.url);
    forged.setCookie(ACCESS_COOKIE, 'forged');

    expect((await anonymous.get('/private')).status).toBe(401);
    expect((await forged.get('/private')).status).toBe(401);
  });

  it('blocks unverified users from verified-only routes with a 403', async () => {
    const { client } = await loggedInClient('b@example.com');
    const res = await client.get('/verified-only');
    const body = (await res.json()) as ApiErrorBody;

    expect(res.status).toBe(403);
    expect(body.error.code).toBe('FORBIDDEN');
  });

  it('lets verified users through', async () => {
    const { client, userId } = await loggedInClient('c@example.com');
    await auth.store.users.markEmailVerified(userId);

    expect((await client.get('/verified-only')).status).toBe(200);
  });
});
