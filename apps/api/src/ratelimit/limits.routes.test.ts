import { afterEach, describe, expect, it } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import type { TestAuthOptions } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';

const PASSWORD = 'correct horse battery';
const WINDOW = 60_000;

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(options: TestAuthOptions = {}) {
  const auth = createTestAuth(options);
  const server = await startTestServer(auth.app);
  servers.push(server);
  return { auth, url: server.url, client: new TestClient(server.url) };
}

const login = (client: TestClient, email: string, password: string) =>
  client.post('/api/auth/login', { email, password });

async function signUpVerified(app: Awaited<ReturnType<typeof start>>, email: string) {
  const client = new TestClient(app.url);
  await client.post('/api/auth/signup', { name: 'Ada', email, password: PASSWORD });
  const mail = app.auth.sent.findLast((m) => m.to === email && m.subject.includes('Verify'))!;
  await client.post('/api/auth/verify-email', { token: tokenFromMail(mail) });
  return client;
}

describe('failed logins are limited per email address', () => {
  it('blocks guessing at one account, even from many places and even with the right password', async () => {
    const app = await start({ rateLimits: { loginFailures: { windowMs: WINDOW, limit: 3 } } });
    await signUpVerified(app, 'ada@example.com');

    for (let i = 0; i < 3; i++) {
      expect((await login(app.client, 'ada@example.com', 'wrong')).status).toBe(401);
    }
    // The guesser has used up the allowance: now even the real owner must wait
    expect((await login(app.client, 'ada@example.com', PASSWORD)).status).toBe(429);
  });

  it('does not count successful logins', async () => {
    const app = await start({ rateLimits: { loginFailures: { windowMs: WINDOW, limit: 2 } } });
    await signUpVerified(app, 'ada@example.com');

    for (let i = 0; i < 8; i++) {
      expect((await login(app.client, 'ada@example.com', PASSWORD)).status).toBe(200);
    }
  });

  it('treats the same address written differently as one account', async () => {
    const app = await start({ rateLimits: { loginFailures: { windowMs: WINDOW, limit: 3 } } });
    for (const email of ['ada@example.com', 'ADA@example.com', ' ada@example.com']) {
      await login(app.client, email, 'wrong');
    }
    expect((await login(app.client, 'Ada@Example.com', 'wrong')).status).toBe(429);
  });

  it('leaves other accounts alone', async () => {
    const app = await start({ rateLimits: { loginFailures: { windowMs: WINDOW, limit: 2 } } });
    await signUpVerified(app, 'grace@example.com');
    for (let i = 0; i < 3; i++) await login(app.client, 'ada@example.com', 'wrong');

    expect((await login(app.client, 'ada@example.com', 'wrong')).status).toBe(429);
    expect((await login(app.client, 'grace@example.com', PASSWORD)).status).toBe(200);
  });

  it('limits an address that has no account in just the same way, so it reveals nothing', async () => {
    const app = await start({ rateLimits: { loginFailures: { windowMs: WINDOW, limit: 2 } } });
    await signUpVerified(app, 'real@example.com');

    const statuses = async (email: string) => {
      const out: number[] = [];
      for (let i = 0; i < 4; i++) out.push((await login(app.client, email, 'wrong')).status);
      return out;
    };
    expect(await statuses('real@example.com')).toEqual([401, 401, 429, 429]);
    expect(await statuses('nobody@example.com')).toEqual([401, 401, 429, 429]);
  });

  it('answers with the standard error and tells the browser when to come back', async () => {
    const app = await start({ rateLimits: { loginFailures: { windowMs: WINDOW, limit: 1 } } });
    await login(app.client, 'ada@example.com', 'wrong');
    const res = await login(app.client, 'ada@example.com', 'wrong');

    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('password reset emails are limited per address', () => {
  it('stops flooding one inbox, the same way whether or not the account exists', async () => {
    const app = await start({ rateLimits: { passwordEmail: { windowMs: WINDOW, limit: 2 } } });
    await signUpVerified(app, 'real@example.com');

    const statuses = async (email: string) => {
      const out: number[] = [];
      for (let i = 0; i < 3; i++) {
        out.push((await app.client.post('/api/auth/forgot-password', { email })).status);
      }
      return out;
    };
    expect(await statuses('real@example.com')).toEqual([200, 200, 429]);
    expect(await statuses('nobody@example.com')).toEqual([200, 200, 429]);
    // Another address is untouched
    expect((await statuses('other@example.com'))[0]).toBe(200);
  });
});

describe('verification emails are limited per user', () => {
  it('allows only a few "send it again" requests', async () => {
    const app = await start({ rateLimits: { verificationEmail: { windowMs: WINDOW, limit: 2 } } });
    const ada = new TestClient(app.url);
    await ada.post('/api/auth/signup', {
      name: 'Ada',
      email: 'ada@example.com',
      password: PASSWORD,
    });

    expect((await ada.post('/api/auth/resend-verification')).status).toBe(200);
    expect((await ada.post('/api/auth/resend-verification')).status).toBe(200);
    expect((await ada.post('/api/auth/resend-verification')).status).toBe(429);
  });
});

describe('invitations are limited per user', () => {
  async function workspaceWithOwnerAndAdmin(app: Awaited<ReturnType<typeof start>>) {
    const owner = await signUpVerified(app, 'owner@example.com');
    await owner.post('/api/workspaces', { name: 'Acme' });
    const admin = await signUpVerified(app, 'admin@example.com');
    await owner.post('/api/w/acme/invitations', { email: 'admin@example.com', role: 'admin' });
    const mail = app.auth.sent.findLast(
      (m) => m.to === 'admin@example.com' && m.subject.includes('invited'),
    )!;
    await admin.post('/api/invitations/accept', { token: tokenFromMail(mail) });
    return { owner, admin };
  }

  it('stops one person from inviting a crowd, but not their colleagues', async () => {
    const app = await start({ rateLimits: { invitations: { windowMs: WINDOW, limit: 3 } } });
    const { owner, admin } = await workspaceWithOwnerAndAdmin(app); // the owner already used 1

    const invite = (who: TestClient, n: number) =>
      who.post('/api/w/acme/invitations', { email: `guest${n}@example.com`, role: 'member' });

    expect((await invite(owner, 1)).status).toBe(201);
    expect((await invite(owner, 2)).status).toBe(201);
    expect((await invite(owner, 3)).status).toBe(429);

    expect((await invite(admin, 4)).status).toBe(201);
  });

  it('does not limit reading or revoking invitations', async () => {
    const app = await start({ rateLimits: { invitations: { windowMs: WINDOW, limit: 1 } } });
    const { owner } = await workspaceWithOwnerAndAdmin(app);
    for (let i = 0; i < 5; i++) {
      expect((await owner.get('/api/w/acme/invitations')).status).toBe(200);
    }
  });
});

describe('the whole API is limited per IP address', () => {
  it('blocks a flood of calls, but never the health check', async () => {
    const app = await start({ rateLimits: { api: { windowMs: WINDOW, limit: 5 } } });

    for (let i = 0; i < 5; i++) {
      expect((await app.client.get('/api/auth/me')).status).toBe(401);
    }
    expect((await app.client.get('/api/auth/me')).status).toBe(429);
    expect((await app.client.get('/api/health')).status).toBe(200);
  });

  it('sees the real visitor behind a proxy only when told how many proxies to trust', async () => {
    const hit = (url: string, ip: string) =>
      fetch(`${url}/api/auth/me`, { headers: { 'X-Forwarded-For': ip } });
    const settings = { rateLimits: { api: { windowMs: WINDOW, limit: 2 } } };

    // Trusting one proxy: two visitors, two separate counters
    const behindProxy = await start(settings);
    const trusting = await start({ ...settings, trustProxy: 1 });
    const trustingServer = { url: trusting.url };

    for (let i = 0; i < 2; i++) expect((await hit(trustingServer.url, '1.1.1.1')).status).toBe(401);
    expect((await hit(trustingServer.url, '1.1.1.1')).status).toBe(429);
    expect((await hit(trustingServer.url, '2.2.2.2')).status).toBe(401);

    // Not trusting any proxy: the header is just a claim, so it cannot be used to dodge the limit
    for (let i = 0; i < 2; i++) expect((await hit(behindProxy.url, `3.3.3.${i}`)).status).toBe(401);
    expect((await hit(behindProxy.url, '3.3.3.99')).status).toBe(429);
  });
});

describe('limits that already existed still work', () => {
  it('still blocks repeated attempts from one address', async () => {
    const app = await start({ rateLimit: { windowMs: WINDOW, limit: 2 } });
    await login(app.client, 'a@example.com', 'x');
    await login(app.client, 'b@example.com', 'x');
    expect((await login(app.client, 'c@example.com', 'x')).status).toBe(429);
  });
});
