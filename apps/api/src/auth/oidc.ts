import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SignJWT, createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';

/** What an outside provider tells us about the person who just signed in there. */
export interface ExternalClaims {
  provider: string;
  /** The provider's stable id for the person */
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

/** Why a sign-in at the provider was refused. Safe to show as a short code, never as details. */
export class OidcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OidcError';
  }
}

export interface OidcProvider {
  name: string;
  /** The address to send the browser to, to sign in at the provider */
  authorizationUrl(input: {
    state: string;
    nonce: string;
    codeChallenge: string;
    redirectUri: string;
  }): string;
  /** Swaps the one-time code for the person's verified identity. Throws OidcError if anything is off. */
  exchange(input: {
    code: string;
    codeVerifier: string;
    nonce: string;
    redirectUri: string;
  }): Promise<ExternalClaims>;
}

// ---- Google ----------------------------------------------------------------------------

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export interface GoogleProviderOptions {
  clientId: string;
  clientSecret: string;
  /** Tests give their own network and signing keys; production uses fetch and Google's published keys */
  fetch?: typeof fetch;
  keys?: JWTVerifyGetKey;
  now?: () => Date;
}

export function createGoogleProvider({
  clientId,
  clientSecret,
  fetch: doFetch = fetch,
  keys = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL)),
  now = () => new Date(),
}: GoogleProviderOptions): OidcProvider {
  return {
    name: 'google',

    authorizationUrl({ state, nonce, codeChallenge, redirectUri }) {
      const url = new URL(GOOGLE_AUTH_URL);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }).toString();
      return url.toString();
    },

    async exchange({ code, codeVerifier, nonce, redirectUri }) {
      const response = await doFetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      // Never include the response in the error: it can echo secrets
      if (!response.ok) throw new OidcError(`token endpoint answered ${response.status}`);
      const body = (await response.json()) as { id_token?: unknown };
      if (typeof body.id_token !== 'string') throw new OidcError('no id_token in the response');

      let payload;
      try {
        ({ payload } = await jwtVerify(body.id_token, keys, {
          issuer: GOOGLE_ISSUERS,
          audience: clientId,
          algorithms: ['RS256'],
          currentDate: now(),
        }));
      } catch {
        throw new OidcError('id_token failed verification');
      }

      // The nonce ties this id_token to the sign-in we started (stops a replayed token)
      if (typeof payload.nonce !== 'string' || !safeEqual(payload.nonce, nonce)) {
        throw new OidcError('nonce mismatch');
      }
      if (!payload.sub) throw new OidcError('no subject');
      if (typeof payload.email !== 'string' || payload.email === '') {
        throw new OidcError('no email');
      }
      // Google sends a boolean, but some versions of the spec allow the string "true"
      const emailVerified = payload.email_verified === true || payload.email_verified === 'true';

      return {
        provider: 'google',
        subject: payload.sub,
        email: payload.email.toLowerCase(),
        emailVerified,
        name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : null,
      };
    },
  };
}

// ---- The sign-in attempt's secrets ------------------------------------------------------

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Fresh secrets for one sign-in attempt: CSRF state, replay nonce and the PKCE pair. */
export function newSignInAttempt() {
  const verifier = randomBytes(32).toString('base64url');
  return {
    state: randomBytes(24).toString('base64url'),
    nonce: randomBytes(24).toString('base64url'),
    codeVerifier: verifier,
    codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
  };
}

export interface SignInAttempt {
  state: string;
  nonce: string;
  codeVerifier: string;
}

const ATTEMPT_AUDIENCE = 'taskhive-sso-attempt';
export const ATTEMPT_TTL_SECONDS = 10 * 60;
const key = (secret: string) => new TextEncoder().encode(secret);

/**
 * The attempt's secrets travel in a short-lived signed cookie, so no server memory is needed
 * (it works across several servers) and only the browser that started the sign-in can finish it.
 */
export function sealAttempt(secret: string, attempt: SignInAttempt, now = new Date()) {
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({ ...attempt })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(ATTEMPT_AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + ATTEMPT_TTL_SECONDS)
    .sign(key(secret));
}

export async function openAttempt(
  secret: string,
  sealed: string,
  now = new Date(),
): Promise<SignInAttempt | null> {
  try {
    const { payload } = await jwtVerify(sealed, key(secret), {
      audience: ATTEMPT_AUDIENCE,
      algorithms: ['HS256'],
      currentDate: now,
    });
    const { state, nonce, codeVerifier } = payload;
    if (
      typeof state !== 'string' ||
      typeof nonce !== 'string' ||
      typeof codeVerifier !== 'string'
    ) {
      return null;
    }
    return { state, nonce, codeVerifier };
  } catch {
    return null;
  }
}
