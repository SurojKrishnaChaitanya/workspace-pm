import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestAuth } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { createFakeOidcProvider } from '../test/fake-oidc-provider.js';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './constants.js';

const CLIENT = 'http://localhost:5173';

describe('Continue with Google', () => {
  let auth: ReturnType<typeof createTestAuth>;
  let fake: ReturnType<typeof createFakeOidcProvider>;
  let server: TestServer;

  beforeEach(async () => {
    fake = createFakeOidcProvider();
    auth = createTestAuth({ oidcProvider: fake.provider });
    server = await startTestServer(auth.app);
  });
  afterEach(async () => {
    await server.close();
  });

  const get = (path: string, cookie?: string) =>
    fetch(`${server.url}${path}`, {
      redirect: 'manual',
      headers: cookie ? { Cookie: cookie } : {},
    });
  const cookiesOf = (res: Response) =>
    res.headers.getSetCookie().map((c) => c.split(';')[0] as string);
  const cookieNamed = (res: Response, name: string) =>
    cookiesOf(res).find((c) => c.startsWith(`${name}=`));
  const location = (res: Response) => new URL(res.headers.get('location') ?? '', CLIENT);

  /** Presses the button: returns the cookie to send back and the state Google was given */
  async function start() {
    const res = await get('/api/auth/sso/google/start');
    expect(res.status).toBe(302);
    const attempt = cookieNamed(res, 'sso_attempt');
    expect(attempt).toBeDefined();
    return {
      cookie: attempt as string,
      state: location(res).searchParams.get('state') as string,
      res,
    };
  }

  async function finish(code: string, state: string, cookie?: string) {
    return get(
      `/api/auth/sso/google/callback?code=${code}&state=${encodeURIComponent(state)}`,
      cookie,
    );
  }

  it('says which providers are on', async () => {
    expect(await (await get('/api/auth/sso/providers')).json()).toEqual({ google: true });
    const off = createTestAuth();
    const offServer = await startTestServer(off.app);
    try {
      const res = await fetch(`${offServer.url}/api/auth/sso/providers`);
      expect(await res.json()).toEqual({ google: false });
      const started = await fetch(`${offServer.url}/api/auth/sso/google/start`, {
        redirect: 'manual',
      });
      expect(new URL(started.headers.get('location') ?? '').searchParams.get('sso_error')).toBe(
        'unavailable',
      );
    } finally {
      await offServer.close();
    }
  });

  it('start sends the browser to Google with state, nonce and a PKCE challenge, and keeps the secrets in a private cookie', async () => {
    const { res, state } = await start();
    expect(new URL(res.headers.get('location') ?? '').host).toBe('accounts.example.com');
    expect(state.length).toBeGreaterThan(20);
    const raw = res.headers.getSetCookie().find((c) => c.startsWith('sso_attempt='));
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    expect(raw).toMatch(/Path=\/api\/auth\/sso/);
    expect(fake.seen[0]?.redirectUri).toBe(`${CLIENT}/api/auth/sso/google/callback`);
    // The verifier is not in the address: only its hash
    expect(fake.seen[0]?.challenge).toBeTruthy();
  });

  it('a brand-new person gets an account, already verified, and is signed in', async () => {
    const { cookie, state } = await start();
    const res = await finish(fake.signIn(), state, cookie);

    expect(res.status).toBe(302);
    expect(location(res).toString()).toBe(`${CLIENT}/`);
    const access = cookieNamed(res, ACCESS_COOKIE);
    expect(access).toBeDefined();
    expect(cookieNamed(res, REFRESH_COOKIE)).toBeDefined();

    const me = await fetch(`${server.url}/api/auth/me`, { headers: { Cookie: access as string } });
    expect(await me.json()).toMatchObject({
      user: { email: 'asha@example.com', name: 'Asha Rao', emailVerified: true },
    });
    // No verification email: Google already vouched for the address
    expect(auth.sent).toHaveLength(0);
  });

  it('the same Google account signs in to the same user next time, even if its email changed', async () => {
    let attempt = await start();
    await finish(fake.signIn(), attempt.state, attempt.cookie);
    attempt = await start();
    const res = await finish(
      fake.signIn({ email: 'new-address@example.com' }),
      attempt.state,
      attempt.cookie,
    );
    expect(location(res).toString()).toBe(`${CLIENT}/`);
    const access = cookieNamed(res, ACCESS_COOKIE) as string;
    const me = await (
      await fetch(`${server.url}/api/auth/me`, { headers: { Cookie: access } })
    ).json();
    expect(me).toMatchObject({ user: { email: 'asha@example.com' } });
  });

  it('links to an existing password account with the same email when that email is verified', async () => {
    const signup = await fetch(`${server.url}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'asha@example.com',
        name: 'Asha',
        password: 'correct horse battery',
      }),
    });
    const owner = (await signup.json()) as { user: { id: string } };
    await auth.store.users.markEmailVerified(owner.user.id);

    const attempt = await start();
    const res = await finish(fake.signIn(), attempt.state, attempt.cookie);
    const access = cookieNamed(res, ACCESS_COOKIE) as string;
    const me = await (
      await fetch(`${server.url}/api/auth/me`, { headers: { Cookie: access } })
    ).json();
    // The same account, not a second one
    expect(me).toMatchObject({ user: { id: owner.user.id, name: 'Asha' } });
    expect((await auth.store.identities.find('google', 'google-sub-1'))?.userId).toBe(
      owner.user.id,
    );
  });

  it('refuses to link to an UNVERIFIED password account (it could be someone else’s squat on the address)', async () => {
    await fetch(`${server.url}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'asha@example.com',
        name: 'Squatter',
        password: 'correct horse battery',
      }),
    });
    const attempt = await start();
    const res = await finish(fake.signIn(), attempt.state, attempt.cookie);
    expect(location(res).pathname).toBe('/login');
    expect(location(res).searchParams.get('sso_error')).toBe('unverified_account');
    expect(cookieNamed(res, ACCESS_COOKIE)).toBeUndefined();
    expect(await auth.store.identities.find('google', 'google-sub-1')).toBeNull();
  });

  it('refuses a Google account whose email Google has not verified', async () => {
    const attempt = await start();
    const res = await finish(fake.signIn({ emailVerified: false }), attempt.state, attempt.cookie);
    expect(location(res).searchParams.get('sso_error')).toBe('email_not_verified');
    expect(cookieNamed(res, ACCESS_COOKIE)).toBeUndefined();
    expect(await auth.store.users.findByEmail('asha@example.com')).toBeNull();
  });

  it('refuses a callback whose state is not the one we made (someone else’s sign-in pushed onto this browser)', async () => {
    const { cookie } = await start();
    const res = await finish(fake.signIn(), 'a-state-the-attacker-chose', cookie);
    expect(location(res).searchParams.get('sso_error')).toBe('failed');
    expect(cookieNamed(res, ACCESS_COOKIE)).toBeUndefined();
  });

  it('refuses a callback with no attempt cookie, a forged one, or one with the wrong state', async () => {
    const { state } = await start();
    for (const cookie of [undefined, 'sso_attempt=forged', 'sso_attempt=']) {
      const res = await finish(fake.signIn(), state, cookie);
      expect(location(res).searchParams.get('sso_error')).toBe('failed');
    }
  });

  it('works only once: replaying the same callback fails', async () => {
    const { cookie, state } = await start();
    const code = fake.signIn();
    expect(location(await finish(code, state, cookie)).pathname).toBe('/');
    const replay = await finish(code, state, cookie);
    expect(location(replay).searchParams.get('sso_error')).toBe('failed');
  });

  it('a code that the provider refuses leads to a plain failure, with nothing leaked', async () => {
    const { cookie, state } = await start();
    const res = await finish('made-up-code', state, cookie);
    expect(location(res).searchParams.get('sso_error')).toBe('failed');
    expect(res.headers.get('location')).not.toContain('made-up-code');
  });

  it('treats "Cancel" at Google as a cancellation, and an incomplete callback as a failure', async () => {
    const { cookie } = await start();
    const cancelled = await get('/api/auth/sso/google/callback?error=access_denied', cookie);
    expect(location(cancelled).searchParams.get('sso_error')).toBe('cancelled');
    const empty = await get('/api/auth/sso/google/callback', cookie);
    expect(location(empty).searchParams.get('sso_error')).toBe('failed');
  });

  it('only ever redirects into our own app, whatever the request says', async () => {
    const { cookie, state } = await start();
    const res = await get(
      `/api/auth/sso/google/callback?code=${fake.signIn()}&state=${state}&redirect=https://evil.example.com&next=//evil.example.com`,
      cookie,
    );
    expect(location(res).origin).toBe(CLIENT);
  });

  it('a person who signed up with Google can later set a password with "forgot password"', async () => {
    const { cookie, state } = await start();
    await finish(fake.signIn(), state, cookie);
    await fetch(`${server.url}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'asha@example.com' }),
    });
    expect(auth.sent.some((m) => m.to === 'asha@example.com')).toBe(true);
  });

  it('nobody can log in to a Google-created account with a password they guess', async () => {
    const { cookie, state } = await start();
    await finish(fake.signIn(), state, cookie);
    for (const password of ['', 'password', 'correct horse battery']) {
      const res = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'asha@example.com', password: password || 'x' }),
      });
      expect(res.status).toBe(401);
    }
  });
});
