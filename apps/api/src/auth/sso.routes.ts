import { Router } from 'express';
import type { RequestHandler, Response } from 'express';
import type { Env } from '../config/env.js';
import type { Logger } from '../lib/logger.js';
import { SsoError } from './auth.service.js';
import type { AuthService, RequestMeta } from './auth.service.js';
import { setAuthCookies } from './cookies.js';
import {
  ATTEMPT_TTL_SECONDS,
  OidcError,
  newSignInAttempt,
  openAttempt,
  safeEqual,
  sealAttempt,
} from './oidc.js';
import type { OidcProvider } from './oidc.js';

export interface SsoRouterDeps {
  provider: OidcProvider | null;
  service: AuthService;
  env: Pick<Env, 'NODE_ENV' | 'CLIENT_URL'> & { JWT_ACCESS_SECRET: string };
  logger: Pick<Logger, 'warn' | 'info'>;
  limiter?: RequestHandler;
}

const ATTEMPT_COOKIE = 'sso_attempt';

/**
 * "Continue with Google". Mounted at /api/auth/sso:
 *   GET /providers          which outside logins this server offers
 *   GET /google/start       sends the browser to Google
 *   GET /google/callback    Google sends it back here with a one-time code
 *
 * The browser always ends up on a page of OUR app (the login page with ?sso_error=<code> if it
 * failed, the workspace list if it worked). The destination is fixed, never taken from the
 * request, so this cannot be used as an open redirect. Nothing the provider returns is shown or logged.
 */
export function createSsoRouter({
  provider,
  service,
  env,
  logger,
  limiter = (_req, _res, next) => next(),
}: SsoRouterDeps) {
  const router = Router();
  const secure = env.NODE_ENV === 'production';
  // The browser reaches the API through the web address (a proxy in development, the same
  // site in production), so that is the address Google must call back
  const redirectUri = new URL('/api/auth/sso/google/callback', env.CLIENT_URL).toString();
  const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, secure, path: '/api/auth/sso' };

  const toApp = (res: Response, path: string, query?: Record<string, string>) => {
    const url = new URL(path, env.CLIENT_URL);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    res.redirect(url.toString());
  };
  const fail = (res: Response, reason: string) => {
    res.clearCookie(ATTEMPT_COOKIE, cookieOptions);
    toApp(res, '/login', { sso_error: reason });
  };

  router.get('/providers', (_req, res) => {
    res.json({ google: provider !== null });
  });

  router.get('/google/start', limiter, async (_req, res) => {
    if (!provider) return fail(res, 'unavailable');
    const attempt = newSignInAttempt();
    res.cookie(ATTEMPT_COOKIE, await sealAttempt(env.JWT_ACCESS_SECRET, attempt), {
      ...cookieOptions,
      maxAge: ATTEMPT_TTL_SECONDS * 1000,
    });
    res.redirect(
      provider.authorizationUrl({
        state: attempt.state,
        nonce: attempt.nonce,
        codeChallenge: attempt.codeChallenge,
        redirectUri,
      }),
    );
  });

  router.get('/google/callback', limiter, async (req, res) => {
    if (!provider) return fail(res, 'unavailable');

    const { code, state, error } = req.query;
    // The person pressed "Cancel" at Google, or Google refused
    if (typeof error === 'string') return fail(res, 'cancelled');
    if (typeof code !== 'string' || typeof state !== 'string') return fail(res, 'failed');

    const sealed: unknown = (req.cookies as Record<string, unknown> | undefined)?.[ATTEMPT_COOKIE];
    const attempt =
      typeof sealed === 'string' ? await openAttempt(env.JWT_ACCESS_SECRET, sealed) : null;
    // No cookie, an old one, or a state that is not the one we made: not our sign-in (CSRF)
    if (!attempt || !safeEqual(attempt.state, state)) return fail(res, 'failed');
    // One use: a replayed callback finds no cookie
    res.clearCookie(ATTEMPT_COOKIE, cookieOptions);

    try {
      const claims = await provider.exchange({
        code,
        codeVerifier: attempt.codeVerifier,
        nonce: attempt.nonce,
        redirectUri,
      });
      const meta: RequestMeta = { userAgent: req.get('user-agent')?.slice(0, 300), ip: req.ip };
      const session = await service.loginWithIdentity(claims, meta);
      setAuthCookies(res, session, secure);
      logger.info({ userId: session.user.id, provider: provider.name }, 'signed in with SSO');
      toApp(res, '/');
    } catch (err) {
      if (err instanceof SsoError) return fail(res, err.reason);
      if (err instanceof OidcError) {
        // The reason is ours (no provider payload), useful when setup is wrong
        logger.warn({ reason: err.message }, 'SSO sign-in refused');
        return fail(res, 'failed');
      }
      throw err;
    }
  });

  return router;
}
