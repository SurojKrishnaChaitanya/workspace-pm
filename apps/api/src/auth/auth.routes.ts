import {
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  verifyEmailSchema,
} from '@app/shared';
import type {
  AuthResponse,
  ForgotPasswordInput,
  LoginInput,
  MessageResponse,
  ResetPasswordInput,
  SignupInput,
  VerifyEmailInput,
} from '@app/shared';
import { Router } from 'express';
import type { Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Env } from '../config/env.js';
import { RateLimitedError, UnauthenticatedError } from '../lib/errors.js';
import { validate } from '../middleware/validate.js';
import type { AuthService, RequestMeta } from './auth.service.js';
import { createAuthenticate, getAuth } from './authenticate.js';
import { clearAuthCookies, setAuthCookies } from './cookies.js';
import { REFRESH_COOKIE } from './constants.js';

export interface AuthRouterDeps {
  service: AuthService;
  env: Pick<Env, 'NODE_ENV'>;
  /** Attempts allowed per IP address and time window on the sensitive endpoints */
  rateLimit?: { windowMs: number; limit: number };
}

const DEFAULT_RATE_LIMIT = { windowMs: 15 * 60 * 1000, limit: 30 };

function requestMeta(req: Request): RequestMeta {
  return { userAgent: req.get('user-agent')?.slice(0, 300), ip: req.ip };
}

export function createAuthRouter({ service, env, rateLimit: limits }: AuthRouterDeps) {
  const router = Router();
  const secure = env.NODE_ENV === 'production';
  const authenticate = createAuthenticate(service);

  // Slows down password guessing and email flooding. Counts are kept in memory for now;
  // Phase 3 moves them to Redis so they are shared between server instances.
  const limiter = rateLimit({
    ...(limits ?? DEFAULT_RATE_LIMIT),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new RateLimitedError()),
  });

  router.post('/signup', limiter, validate({ body: signupSchema }), async (req, res) => {
    const session = await service.signup(req.body as SignupInput, requestMeta(req));
    setAuthCookies(res, session, secure);
    res.status(201).json({ user: session.user } satisfies AuthResponse);
  });

  router.post('/login', limiter, validate({ body: loginSchema }), async (req, res) => {
    const session = await service.login(req.body as LoginInput, requestMeta(req));
    setAuthCookies(res, session, secure);
    res.json({ user: session.user } satisfies AuthResponse);
  });

  router.post('/refresh', async (req, res) => {
    const token: unknown = req.cookies?.[REFRESH_COOKIE];
    if (typeof token !== 'string' || token === '') throw new UnauthenticatedError();

    try {
      const session = await service.refresh(token);
      setAuthCookies(res, session, secure);
      res.json({ user: session.user } satisfies AuthResponse);
    } catch (err) {
      // A refresh token that is rejected is useless; stop the browser from sending it again
      clearAuthCookies(res, secure);
      throw err;
    }
  });

  router.post('/logout', async (req, res) => {
    const token: unknown = req.cookies?.[REFRESH_COOKIE];
    await service.logout(typeof token === 'string' ? token : undefined);
    clearAuthCookies(res, secure);
    res.status(204).end();
  });

  router.get('/me', authenticate, async (req, res) => {
    const user = await service.getUser(getAuth(req).userId);
    if (!user) {
      clearAuthCookies(res, secure);
      throw new UnauthenticatedError();
    }
    res.json({ user } satisfies AuthResponse);
  });

  router.post('/verify-email', limiter, validate({ body: verifyEmailSchema }), async (req, res) => {
    await service.verifyEmail((req.body as VerifyEmailInput).token);
    res.json({ message: 'Email verified' } satisfies MessageResponse);
  });

  router.post('/resend-verification', limiter, authenticate, async (req, res) => {
    await service.resendVerification(getAuth(req).userId);
    res.json({
      message: 'If your email is not verified yet, we sent a new link',
    } satisfies MessageResponse);
  });

  router.post('/forgot-password', limiter, validate({ body: forgotPasswordSchema }), (req, res) => {
    // Deliberately not awaited: the reply must not depend on whether the account exists
    void service.forgotPassword((req.body as ForgotPasswordInput).email);
    res.json({
      message: 'If an account exists for that email, we sent a reset link',
    } satisfies MessageResponse);
  });

  router.post(
    '/reset-password',
    limiter,
    validate({ body: resetPasswordSchema }),
    async (req, res) => {
      const { token, password } = req.body as ResetPasswordInput;
      await service.resetPassword(token, password);
      clearAuthCookies(res, secure);
      res.json({
        message: 'Password updated. Log in with your new password',
      } satisfies MessageResponse);
    },
  );

  return router;
}
