import type { ApiErrorBody, AuthResponse, MessageResponse } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './constants.js';

const valid = { name: 'Asha', email: 'asha@example.com', password: 'correct horse battery' };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('auth endpoints', () => {
  let current: Date;
  let auth: ReturnType<typeof createTestAuth>;
  let server: TestServer;
  let client: TestClient;

  const advance = (ms: number) => {
    current = new Date(current.getTime() + ms);
  };
  const signup = (overrides: Record<string, unknown> = {}, who = client) =>
    who.post('/api/auth/signup', { ...valid, ...overrides });
  const login = (overrides: Record<string, unknown> = {}, who = client) =>
    who.post('/api/auth/login', { email: valid.email, password: valid.password, ...overrides });
  const errorOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error;

  beforeEach(async () => {
    current = new Date('2026-01-01T00:00:00Z');
    auth = createTestAuth({ now: () => current });
    server = await startTestServer(auth.app);
    client = new TestClient(server.url);
  });
  afterEach(async () => {
    await server.close();
  });

  describe('POST /api/auth/signup', () => {
    it('creates the account, logs the user in and returns only public fields', async () => {
      const res = await signup();
      const body = (await res.json()) as AuthResponse;

      expect(res.status).toBe(201);
      expect(body.user).toMatchObject({ name: 'Asha', email: valid.email, emailVerified: false });
      expect(Object.keys(body.user).sort()).toEqual(['email', 'emailVerified', 'id', 'name']);
      expect(client.cookie(ACCESS_COOKIE)).toBeTruthy();
      expect(client.cookie(REFRESH_COOKIE)).toBeTruthy();
    });

    it('sets safe cookies: httpOnly, SameSite=Lax, refresh limited to the auth path', async () => {
      const res = await signup();
      const cookies = res.headers.getSetCookie();
      const access = cookies.find((c) => c.startsWith(`${ACCESS_COOKIE}=`)) ?? '';
      const refresh = cookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`)) ?? '';

      for (const cookie of [access, refresh]) {
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Lax');
        expect(cookie).not.toContain('Secure'); // plain http in tests
      }
      expect(access).toContain('Path=/;');
      expect(access).toContain('Max-Age=900');
      expect(refresh).toContain('Path=/api/auth');
    });

    it('adds the Secure flag in production', async () => {
      const prod = createTestAuth({ nodeEnv: 'production' });
      const prodServer = await startTestServer(prod.app);
      try {
        const res = await new TestClient(prodServer.url).post('/api/auth/signup', valid);

        for (const cookie of res.headers.getSetCookie()) expect(cookie).toContain('Secure');
      } finally {
        await prodServer.close();
      }
    });

    it('stores a hash, never the password', async () => {
      await signup();
      const user = await auth.store.users.findByEmail(valid.email);

      expect(user?.passwordHash.startsWith('scrypt$')).toBe(true);
      expect(user?.passwordHash).not.toContain(valid.password);
    });

    it('cleans up the email address', async () => {
      const res = await signup({ email: '  ASHA@Example.COM ' });
      const body = (await res.json()) as AuthResponse;

      expect(body.user.email).toBe('asha@example.com');
    });

    it('sends a verification email with a link to the web app', async () => {
      await signup();

      expect(auth.sent).toHaveLength(1);
      expect(auth.sent[0]?.to).toBe(valid.email);
      expect(auth.sent[0]?.text).toContain('http://localhost:5173/verify-email?token=');
    });

    it('still succeeds when the email cannot be sent', async () => {
      const broken = createTestAuth({
        mailer: { send: () => Promise.reject(new Error('smtp is down')) },
      });
      const brokenServer = await startTestServer(broken.app);
      try {
        const res = await new TestClient(brokenServer.url).post('/api/auth/signup', valid);

        expect(res.status).toBe(201);
      } finally {
        await brokenServer.close();
      }
    });

    it('refuses an email that is already registered, in any letter case', async () => {
      await signup();
      const res = await signup({ email: 'ASHA@example.com' }, new TestClient(server.url));
      const error = await errorOf(res);

      expect(res.status).toBe(409);
      expect(error.code).toBe('CONFLICT');
    });

    it('rejects invalid input and says which fields are wrong', async () => {
      const res = await signup({ name: ' ', email: 'not-an-email', password: 'short' });
      const error = await errorOf(res);
      const fields = (error.details as { path: string }[]).map((d) => d.path).sort();

      expect(res.status).toBe(400);
      expect(error.code).toBe('VALIDATION_ERROR');
      expect(fields).toEqual(['email', 'name', 'password']);
    });

    it('ignores fields the client should not control', async () => {
      const res = await signup({ emailVerified: true, id: 'chosen-id', role: 'owner' });
      const body = (await res.json()) as AuthResponse;

      expect(body.user.emailVerified).toBe(false);
      expect(body.user.id).not.toBe('chosen-id');
    });

    it('rejects form-encoded bodies, which closes the door on cross-site form posts', async () => {
      const res = await fetch(`${server.url}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(valid),
      });

      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/auth/login', () => {
    beforeEach(async () => {
      await signup();
      client = new TestClient(server.url); // a fresh browser with no cookies
    });

    it('logs in with the right password', async () => {
      const res = await login();
      const body = (await res.json()) as AuthResponse;

      expect(res.status).toBe(200);
      expect(body.user.email).toBe(valid.email);
      expect(client.cookie(ACCESS_COOKIE)).toBeTruthy();
    });

    it('accepts the email in any letter case', async () => {
      expect((await login({ email: 'ASHA@EXAMPLE.COM' })).status).toBe(200);
    });

    it('gives the same answer for a wrong password and an unknown email', async () => {
      const wrongPassword = await login({ password: 'wrong password here' });
      const unknownEmail = await login({ email: 'nobody@example.com' });

      expect(wrongPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(await errorOf(wrongPassword)).toMatchObject({ message: 'Invalid email or password' });
      expect(await errorOf(unknownEmail)).toMatchObject({ message: 'Invalid email or password' });
      expect(client.cookie(ACCESS_COOKIE)).toBeUndefined();
    });
  });

  describe('GET /api/auth/me', () => {
    it('returns the logged-in user', async () => {
      await signup();
      const res = await client.get('/api/auth/me');
      const body = (await res.json()) as AuthResponse;

      expect(res.status).toBe(200);
      expect(body.user.email).toBe(valid.email);
    });

    it('rejects a request with no cookies', async () => {
      expect((await client.get('/api/auth/me')).status).toBe(401);
    });

    it('rejects a forged or garbage token', async () => {
      client.setCookie(ACCESS_COOKIE, 'garbage');

      expect((await client.get('/api/auth/me')).status).toBe(401);
    });

    it('rejects an expired access token, then works again after a refresh', async () => {
      await signup();
      advance(16 * MINUTE);

      expect((await client.get('/api/auth/me')).status).toBe(401);
      expect((await client.post('/api/auth/refresh')).status).toBe(200);
      expect((await client.get('/api/auth/me')).status).toBe(200);
    });
  });

  describe('POST /api/auth/refresh', () => {
    it('hands out a new refresh token each time', async () => {
      await signup();
      const before = client.cookie(REFRESH_COOKIE);

      const res = await client.post('/api/auth/refresh');

      expect(res.status).toBe(200);
      expect(client.cookie(REFRESH_COOKIE)).toBeTruthy();
      expect(client.cookie(REFRESH_COOKIE)).not.toBe(before);
    });

    it('needs a refresh cookie', async () => {
      expect((await client.post('/api/auth/refresh')).status).toBe(401);
    });

    it('revokes the whole session if an old token is replayed', async () => {
      await signup();
      const stolen = client.cookie(REFRESH_COOKIE) ?? '';
      await client.post('/api/auth/refresh'); // the real user rotates it

      const thief = new TestClient(server.url);
      thief.setCookie(REFRESH_COOKIE, stolen);
      expect((await thief.post('/api/auth/refresh')).status).toBe(401);

      // The replay also killed the real user's newest token
      expect((await client.post('/api/auth/refresh')).status).toBe(401);
    });

    it('stops working after the session expires', async () => {
      await signup();
      advance(31 * DAY);

      expect((await client.post('/api/auth/refresh')).status).toBe(401);
    });

    it('clears the cookies when the token is rejected', async () => {
      client.setCookie(REFRESH_COOKIE, 'not-a-real-token');
      await client.post('/api/auth/refresh');

      expect(client.cookie(REFRESH_COOKIE)).toBeUndefined();
    });
  });

  describe('POST /api/auth/logout', () => {
    it('ends the session and clears the cookies', async () => {
      await signup();
      const refreshToken = client.cookie(REFRESH_COOKIE) ?? '';

      const res = await client.post('/api/auth/logout');

      expect(res.status).toBe(204);
      expect(client.cookie(ACCESS_COOKIE)).toBeUndefined();
      expect(client.cookie(REFRESH_COOKIE)).toBeUndefined();

      // The old refresh token is dead on the server too, not just removed from the browser
      const copy = new TestClient(server.url);
      copy.setCookie(REFRESH_COOKIE, refreshToken);
      expect((await copy.post('/api/auth/refresh')).status).toBe(401);
    });

    it('is fine when nobody is logged in', async () => {
      expect((await client.post('/api/auth/logout')).status).toBe(204);
    });
  });

  describe('email verification', () => {
    it('verifies the email with the link from the email', async () => {
      await signup();
      const token = tokenFromMail(auth.sent[0]!);

      const res = await client.post('/api/auth/verify-email', { token });
      const me = (await (await client.get('/api/auth/me')).json()) as AuthResponse;

      expect(res.status).toBe(200);
      expect(me.user.emailVerified).toBe(true);
    });

    it('works from a browser where the user is not logged in', async () => {
      await signup();
      const token = tokenFromMail(auth.sent[0]!);

      const stranger = new TestClient(server.url);

      expect((await stranger.post('/api/auth/verify-email', { token })).status).toBe(200);
    });

    it('works only once', async () => {
      await signup();
      const token = tokenFromMail(auth.sent[0]!);
      await client.post('/api/auth/verify-email', { token });

      const again = await client.post('/api/auth/verify-email', { token });

      expect(again.status).toBe(400);
    });

    it('expires after 24 hours', async () => {
      await signup();
      const token = tokenFromMail(auth.sent[0]!);
      advance(25 * HOUR);

      expect((await client.post('/api/auth/verify-email', { token })).status).toBe(400);
    });

    it('rejects a made-up token', async () => {
      const res = await client.post('/api/auth/verify-email', { token: 'x'.repeat(43) });

      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('BAD_REQUEST');
    });

    it('rejects a token of the wrong shape', async () => {
      expect((await client.post('/api/auth/verify-email', { token: 'short' })).status).toBe(400);
    });
  });

  describe('POST /api/auth/resend-verification', () => {
    it('needs a logged-in user', async () => {
      expect((await client.post('/api/auth/resend-verification')).status).toBe(401);
    });

    it('sends a new link and disables the old one', async () => {
      await signup();
      const oldToken = tokenFromMail(auth.sent[0]!);

      expect((await client.post('/api/auth/resend-verification')).status).toBe(200);
      expect(auth.sent).toHaveLength(2);
      const newToken = tokenFromMail(auth.sent[1]!);

      expect((await client.post('/api/auth/verify-email', { token: oldToken })).status).toBe(400);
      expect((await client.post('/api/auth/verify-email', { token: newToken })).status).toBe(200);
    });

    it('sends nothing if the email is already verified', async () => {
      await signup();
      await client.post('/api/auth/verify-email', { token: tokenFromMail(auth.sent[0]!) });

      await client.post('/api/auth/resend-verification');

      expect(auth.sent).toHaveLength(1);
    });
  });

  describe('password reset', () => {
    const newPassword = 'a brand new passphrase';

    beforeEach(async () => {
      await signup();
      auth.sent.length = 0;
    });

    it('answers the same way whether or not the account exists', async () => {
      const known = await client.post('/api/auth/forgot-password', { email: valid.email });
      const unknown = await client.post('/api/auth/forgot-password', {
        email: 'nobody@example.com',
      });

      expect(known.status).toBe(200);
      expect(unknown.status).toBe(200);
      expect(await known.json()).toEqual(await unknown.json());
    });

    it('emails a link only to an existing account', async () => {
      await auth.service.forgotPassword('nobody@example.com');
      expect(auth.sent).toHaveLength(0);

      await auth.service.forgotPassword(valid.email);
      expect(auth.sent).toHaveLength(1);
      expect(auth.sent[0]?.text).toContain('/reset-password?token=');
    });

    it('sets a new password: the new one works and the old one does not', async () => {
      await auth.service.forgotPassword(valid.email);
      const token = tokenFromMail(auth.sent[0]!);

      const res = await client.post('/api/auth/reset-password', { token, password: newPassword });
      expect(res.status).toBe(200);

      const fresh = new TestClient(server.url);
      expect((await login({ password: valid.password }, fresh)).status).toBe(401);
      expect((await login({ password: newPassword }, fresh)).status).toBe(200);
    });

    it('signs out every existing session', async () => {
      const otherDevice = new TestClient(server.url);
      await login({}, otherDevice);

      await auth.service.forgotPassword(valid.email);
      await client.post('/api/auth/reset-password', {
        token: tokenFromMail(auth.sent[0]!),
        password: newPassword,
      });

      expect((await otherDevice.post('/api/auth/refresh')).status).toBe(401);
    });

    it('works only once', async () => {
      await auth.service.forgotPassword(valid.email);
      const token = tokenFromMail(auth.sent[0]!);
      await client.post('/api/auth/reset-password', { token, password: newPassword });

      const again = await client.post('/api/auth/reset-password', {
        token,
        password: 'yet another passphrase',
      });

      expect(again.status).toBe(400);
    });

    it('expires after one hour', async () => {
      await auth.service.forgotPassword(valid.email);
      const token = tokenFromMail(auth.sent[0]!);
      advance(61 * MINUTE);

      const res = await client.post('/api/auth/reset-password', { token, password: newPassword });

      expect(res.status).toBe(400);
    });

    it('keeps the link usable when the new password is too weak', async () => {
      await auth.service.forgotPassword(valid.email);
      const token = tokenFromMail(auth.sent[0]!);

      const weak = await client.post('/api/auth/reset-password', { token, password: 'short' });
      const good = await client.post('/api/auth/reset-password', { token, password: newPassword });

      expect(weak.status).toBe(400);
      expect(good.status).toBe(200);
    });

    it('only honours the newest link', async () => {
      await auth.service.forgotPassword(valid.email);
      await auth.service.forgotPassword(valid.email);
      const [first, second] = auth.sent.map(tokenFromMail);

      expect(
        (await client.post('/api/auth/reset-password', { token: first, password: newPassword }))
          .status,
      ).toBe(400);
      expect(
        (await client.post('/api/auth/reset-password', { token: second, password: newPassword }))
          .status,
      ).toBe(200);
    });
  });

  describe('rate limiting', () => {
    it('blocks repeated attempts from one address', async () => {
      const limited = createTestAuth({ rateLimit: { windowMs: 60_000, limit: 3 } });
      const limitedServer = await startTestServer(limited.app);
      try {
        const who = new TestClient(limitedServer.url);
        const attempt = () => who.post('/api/auth/login', { email: valid.email, password: 'nope' });

        expect((await attempt()).status).toBe(401);
        expect((await attempt()).status).toBe(401);
        expect((await attempt()).status).toBe(401);

        const blocked = await attempt();
        expect(blocked.status).toBe(429);
        expect((await errorOf(blocked)).code).toBe('RATE_LIMITED');
      } finally {
        await limitedServer.close();
      }
    });

    it('does not slow down refresh or logout', async () => {
      const limited = createTestAuth({ rateLimit: { windowMs: 60_000, limit: 1 } });
      const limitedServer = await startTestServer(limited.app);
      try {
        const who = new TestClient(limitedServer.url);
        await who.post('/api/auth/signup', valid);

        for (let i = 0; i < 5; i++) {
          expect((await who.post('/api/auth/refresh')).status).toBe(200);
        }
      } finally {
        await limitedServer.close();
      }
    });
  });

  it('returns messages in the shared format', async () => {
    const res = await client.post('/api/auth/forgot-password', { email: valid.email });
    const body = (await res.json()) as MessageResponse;

    expect(typeof body.message).toBe('string');
  });
});
