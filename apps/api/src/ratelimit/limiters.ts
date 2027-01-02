import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import { getAuth } from '../auth/authenticate.js';
import { RateLimitedError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import { createRateLimitStore } from './store.js';

export interface RateLimitSettings {
  windowMs: number;
  limit: number;
}

/** What each limiter allows. Every limit is per window, per "who" (listed in the comment). */
export const DEFAULT_RATE_LIMITS = {
  /** Every API call, per IP address. Generous: a busy board makes many calls. */
  api: { windowMs: 60_000, limit: 600 },
  /** Signup, login, password reset and so on, per IP address. */
  auth: { windowMs: 15 * 60_000, limit: 30 },
  /** FAILED logins per email address, whatever the IP: stops guessing spread over many IPs. */
  loginFailures: { windowMs: 15 * 60_000, limit: 10 },
  /** Password-reset emails per email address: stops flooding someone's inbox. */
  passwordEmail: { windowMs: 60 * 60_000, limit: 3 },
  /** "Send the verification email again", per signed-in user. */
  verificationEmail: { windowMs: 60 * 60_000, limit: 5 },
  /** Invitations sent, per signed-in user: each one is an email to a stranger. */
  invitations: { windowMs: 60 * 60_000, limit: 30 },
  /** Checkout and billing-portal pages, per signed-in user: each one is a call to the payment provider. */
  billingSessions: { windowMs: 60 * 60_000, limit: 20 },
} satisfies Record<string, RateLimitSettings>;

export type LimiterName = keyof typeof DEFAULT_RATE_LIMITS;
export type Limiters = Record<LimiterName, RequestHandler>;

export interface LimiterOptions {
  /** Without Redis, counts live in this server's memory. */
  redis?: Redis;
  /** See createRateLimitStore */
  keyPrefix?: string;
  logger: Pick<Logger, 'warn'>;
  /** Override some limits (tests use tiny ones). */
  settings?: Partial<Record<LimiterName, RateLimitSettings>>;
}

const byIp = (req: Request) => ipKeyGenerator(req.ip ?? 'unknown');

/** The email in a request body, lower-cased, so "Ada@x.com" and "ada@x.com " share one counter. */
function byEmail(req: Request): string {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? `email:${email.trim().toLowerCase()}` : `ip:${byIp(req)}`;
}

const byUser = (req: Request) => `user:${getAuth(req).userId}`;

/** Builds all the limiters. Create it once and share it; each limiter counts separately. */
export function createLimiters(options: LimiterOptions): Limiters {
  const make = (
    name: LimiterName,
    keyGenerator: (req: Request) => string,
    extra: { skipSuccessfulRequests?: boolean; skip?: (req: Request) => boolean } = {},
  ): RequestHandler =>
    rateLimit({
      ...(options.settings?.[name] ?? DEFAULT_RATE_LIMITS[name]),
      keyGenerator,
      store: createRateLimitStore({
        name,
        redis: options.redis,
        keyPrefix: options.keyPrefix,
        logger: options.logger,
      }),
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      // The limiter decides alone; a failure inside the store is handled by the store itself
      passOnStoreError: true,
      handler: (_req, _res, next) => next(new RateLimitedError()),
      ...extra,
    });

  return {
    // Health checks come from the hosting platform every few seconds: never limit them
    api: make('api', byIp, { skip: (req) => req.path.startsWith('/health') }),
    auth: make('auth', byIp),
    // Only failed logins count, so signing in correctly never uses up the allowance
    loginFailures: make('loginFailures', byEmail, { skipSuccessfulRequests: true }),
    passwordEmail: make('passwordEmail', byEmail),
    verificationEmail: make('verificationEmail', byUser),
    invitations: make('invitations', byUser),
    billingSessions: make('billingSessions', byUser),
  };
}
