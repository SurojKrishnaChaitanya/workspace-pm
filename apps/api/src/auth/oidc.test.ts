import type { KeyObject } from 'node:crypto';
type Key = KeyObject | Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import type { JWK } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  OidcError,
  createGoogleProvider,
  newSignInAttempt,
  openAttempt,
  sealAttempt,
} from './oidc.js';

// Offline: ids are signed here with a key made for the test, and "Google's" token endpoint is a stand-in.
const CLIENT_ID = 'test-client-id.apps.example.com';
const SECRET = 'test-client-secret-value';
const NONCE = 'nonce-123';
const NOW = new Date('2026-06-01T12:00:00Z');
const seconds = (d: Date) => Math.floor(d.getTime() / 1000);

let privateKey: Key;
let otherPrivateKey: Key;
let jwks: JWK[];

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherPrivateKey = (await generateKeyPair('RS256')).privateKey;
  jwks = [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }];
});

interface Claims {
  [key: string]: unknown;
}
async function idToken(over: Claims = {}, opts: { key?: Key; alg?: string } = {}) {
  const claims: Claims = {
    sub: 'google-sub-1',
    email: 'Asha@Example.com',
    email_verified: true,
    name: 'Asha Rao',
    nonce: NONCE,
    ...over,
  };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: opts.alg ?? 'RS256', kid: 'k1' })
    .setIssuer((over.iss as string | undefined) ?? 'https://accounts.google.com')
    .setAudience((over.aud as string | undefined) ?? CLIENT_ID)
    .setIssuedAt(seconds(NOW) - 10)
    .setExpirationTime((over.exp as number | undefined) ?? seconds(NOW) + 600)
    .sign(opts.key ?? privateKey);
}

function provider(respond: () => Response | Promise<Response>) {
  const doFetch = vi.fn(async () => respond());
  return {
    doFetch,
    google: createGoogleProvider({
      clientId: CLIENT_ID,
      clientSecret: SECRET,
      fetch: doFetch as unknown as typeof fetch,
      keys: createLocalJWKSet({ keys: jwks }),
      now: () => NOW,
    }),
  };
}
const tokenResponse = async (over?: Claims, opts?: { key?: Key; alg?: string }) =>
  new Response(JSON.stringify({ id_token: await idToken(over, opts) }), { status: 200 });
const input = {
  code: 'the-code',
  codeVerifier: 'the-verifier',
  nonce: NONCE,
  redirectUri: 'http://app/cb',
};

describe('Google provider', () => {
  it('builds the sign-in address with PKCE, state and nonce, and asks for the minimum', () => {
    const { google } = provider(() => new Response('{}'));
    const url = new URL(
      google.authorizationUrl({
        state: 's1',
        nonce: 'n1',
        codeChallenge: 'c1',
        redirectUri: 'http://app/cb',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: 'http://app/cb',
      response_type: 'code',
      scope: 'openid email profile',
      state: 's1',
      nonce: 'n1',
      code_challenge: 'c1',
      code_challenge_method: 'S256',
    });
    expect(url.toString()).not.toContain(SECRET);
  });

  it('swaps the code for a verified identity, lower-casing the email', async () => {
    const { google, doFetch } = provider(() => tokenResponse());
    expect(await google.exchange(input)).toEqual({
      provider: 'google',
      subject: 'google-sub-1',
      email: 'asha@example.com',
      emailVerified: true,
      name: 'Asha Rao',
    });
    const [url, init] = doFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    const sent = new URLSearchParams(init.body as URLSearchParams);
    expect(Object.fromEntries(sent)).toMatchObject({
      code: 'the-code',
      code_verifier: 'the-verifier',
      client_id: CLIENT_ID,
      client_secret: SECRET,
      grant_type: 'authorization_code',
      redirect_uri: 'http://app/cb',
    });
  });

  it('understands email_verified as text, and a missing name', async () => {
    const { google } = provider(() => tokenResponse({ email_verified: 'true', name: undefined }));
    expect(await google.exchange(input)).toMatchObject({ emailVerified: true, name: null });
  });

  it('reports an unverified email as unverified (the service decides what to do)', async () => {
    for (const email_verified of [false, 'false', undefined]) {
      const { google } = provider(() => tokenResponse({ email_verified }));
      expect((await google.exchange(input)).emailVerified).toBe(false);
    }
  });

  it.each([
    ['a different audience (token made for another app)', { aud: 'someone-elses-client' }],
    ['a different issuer', { iss: 'https://evil.example.com' }],
    ['an expired token', { exp: seconds(NOW) - 60 }],
    ['the wrong nonce (a replayed token)', { nonce: 'other-nonce' }],
    ['no nonce', { nonce: undefined }],
    ['no email', { email: undefined }],
  ])('refuses %s', async (_name, over) => {
    const { google } = provider(() => tokenResponse(over));
    await expect(google.exchange(input)).rejects.toBeInstanceOf(OidcError);
  });

  it('refuses a token signed by a key Google does not publish', async () => {
    const { google } = provider(() => tokenResponse({}, { key: otherPrivateKey }));
    await expect(google.exchange(input)).rejects.toBeInstanceOf(OidcError);
  });

  it('refuses a token that is not RS256, however it is signed', async () => {
    const forged = await new SignJWT({
      sub: 'x',
      email: 'a@b.co',
      email_verified: true,
      nonce: NONCE,
    })
      .setProtectedHeader({ alg: 'HS256', kid: 'k1' })
      .setIssuer('https://accounts.google.com')
      .setAudience(CLIENT_ID)
      .setExpirationTime(seconds(NOW) + 600)
      .sign(new TextEncoder().encode('anything'));
    const { google } = provider(() => new Response(JSON.stringify({ id_token: forged })));
    await expect(google.exchange(input)).rejects.toBeInstanceOf(OidcError);
  });

  it('refuses an unsigned token ("alg: none")', async () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'none' })}.${b64({
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      sub: 'x',
      email: 'a@b.co',
      email_verified: true,
      nonce: NONCE,
      exp: seconds(NOW) + 600,
    })}.`;
    const { google } = provider(() => new Response(JSON.stringify({ id_token: unsigned })));
    await expect(google.exchange(input)).rejects.toBeInstanceOf(OidcError);
  });

  it('fails without leaking the provider’s answer when the token endpoint refuses', async () => {
    const { google } = provider(
      () => new Response('{"error":"invalid_grant","secret":"leak"}', { status: 400 }),
    );
    const error = await google.exchange(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OidcError);
    expect(String(error)).not.toContain('leak');
  });

  it('fails when the answer has no id_token', async () => {
    const { google } = provider(() => new Response('{"access_token":"x"}'));
    await expect(google.exchange(input)).rejects.toBeInstanceOf(OidcError);
  });
});

describe('sign-in attempt secrets', () => {
  const secret = 'a-test-secret-that-is-long-enough-123';

  it('makes different secrets each time, with a matching S256 challenge', async () => {
    const a = newSignInAttempt();
    const b = newSignInAttempt();
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
    const { createHash } = await import('node:crypto');
    expect(a.codeChallenge).toBe(createHash('sha256').update(a.codeVerifier).digest('base64url'));
  });

  it('round-trips, and refuses a tampered, expired or foreign cookie', async () => {
    const attempt = newSignInAttempt();
    const mine = { state: attempt.state, nonce: attempt.nonce, codeVerifier: attempt.codeVerifier };
    const sealed = await sealAttempt(secret, mine, NOW);
    expect(await openAttempt(secret, sealed, NOW)).toEqual(mine);
    expect(await openAttempt(secret, sealed + 'x', NOW)).toBeNull();
    expect(await openAttempt('another-secret-that-is-long-enough-1', sealed, NOW)).toBeNull();
    expect(await openAttempt(secret, sealed, new Date(NOW.getTime() + 11 * 60_000))).toBeNull();
    expect(await openAttempt(secret, 'garbage', NOW)).toBeNull();
  });

  it('does not accept an access token as an attempt cookie', async () => {
    const { signAccessToken } = await import('./tokens.js');
    const access = await signAccessToken(secret, 'user-1', 600, NOW);
    expect(await openAttempt(secret, access, NOW)).toBeNull();
  });
});
