import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CLIENT_URL: z.url().default('http://localhost:5173'),
    LOG_LEVEL: z.enum(LOG_LEVELS).optional(),

    MONGODB_URI: z
      .string({ error: 'is required (see .env.example)' })
      .refine((v) => /^mongodb(\+srv)?:\/\//.test(v), {
        error: 'must start with mongodb:// or mongodb+srv://',
      })
      .refine((v) => !/[<>]/.test(v), {
        error: 'still contains <placeholders>; put in your real Atlas user, password and host',
      }),

    // Signs login tokens. Anyone who knows it can forge a login, so it must be long and secret.
    JWT_ACCESS_SECRET: z
      .string({ error: 'is required (see .env.example)' })
      .min(32, { error: 'must be at least 32 characters' })
      .refine((v) => !v.startsWith('replace-me'), {
        error: 'is still the placeholder from .env.example; generate a real secret',
      }),

    // Shared rate limits across servers. Unset: each server counts in its own memory.
    // Hosted Redis gives a URL like rediss://default:<password>@<host>:6379
    REDIS_URL: z
      .string()
      .refine((v) => /^rediss?:\/\//.test(v), { error: 'must start with redis:// or rediss://' })
      .optional(),

    // How many proxies sit between the internet and this server (0 when none), so that rate
    // limits and logs see the visitor's real IP address
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),

    // Real email through Brevo. Leave BREVO_API_KEY unset to print emails in the terminal instead.
    BREVO_API_KEY: z.string().optional(),
    // Must be a sender address you have verified in Brevo
    MAIL_FROM_EMAIL: z.email({ error: 'must be an email address' }).optional(),
    MAIL_FROM_NAME: z.string().min(1).default('TaskHive'),

    // The API process also runs the job worker. Set to "false" to run it separately (npm run worker).
    RUN_WORKER: z
      .enum(['true', 'false'], { error: 'must be true or false' })
      .default('true')
      .transform((value) => value === 'true'),

    // "Continue with Google". Both or neither. The secret belongs only in .env.
    GOOGLE_CLIENT_ID: z.string().min(10).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(10).optional(),

    // Paid plans through Razorpay (India). All four or none, and not together with Stripe.
    RAZORPAY_KEY_ID: z
      .string()
      .refine((v) => /^rzp_(test|live)_/.test(v), {
        error: 'must start with rzp_test_ or rzp_live_',
      })
      .optional(),
    RAZORPAY_KEY_SECRET: z.string().min(8).optional(),
    // The secret you typed when adding the webhook in the Razorpay dashboard
    RAZORPAY_WEBHOOK_SECRET: z.string().min(8).optional(),
    // The Pro plan made in the Razorpay dashboard
    RAZORPAY_PLAN_PRO: z
      .string()
      .refine((v) => v.startsWith('plan_'), { error: 'must start with plan_' })
      .optional(),

    // Paid plans through Stripe. All three or none: unset, the app runs with Free plans only.
    // The keys are secrets: only in .env, never in the repo or in chat.
    STRIPE_SECRET_KEY: z
      .string()
      .refine((v) => /^sk_(test|live)_/.test(v), { error: 'must start with sk_test_ or sk_live_' })
      .optional(),
    STRIPE_WEBHOOK_SECRET: z
      .string()
      .refine((v) => v.startsWith('whsec_'), { error: 'must start with whsec_' })
      .optional(),
    // The recurring price of the Pro plan, made in the Stripe dashboard
    STRIPE_PRICE_PRO: z
      .string()
      .refine((v) => v.startsWith('price_'), { error: 'must start with price_' })
      .optional(),
  })
  .refine((env) => !env.BREVO_API_KEY || env.MAIL_FROM_EMAIL, {
    path: ['MAIL_FROM_EMAIL'],
    error: 'is required when BREVO_API_KEY is set (use the sender address you verified in Brevo)',
  })
  .refine((env) => !env.GOOGLE_CLIENT_ID === !env.GOOGLE_CLIENT_SECRET, {
    path: ['GOOGLE_CLIENT_SECRET'],
    error: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together, or both left out',
  })
  .superRefine((env, ctx) => {
    const rzp = RAZORPAY_VARS.filter((name) => env[name]);
    if (rzp.length > 0 && rzp.length < RAZORPAY_VARS.length) {
      for (const name of RAZORPAY_VARS) {
        if (!env[name]) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: `is required when ${rzp.join(' / ')} is set (billing needs all of ${RAZORPAY_VARS.join(', ')})`,
          });
        }
      }
    }
    // One payment provider at a time: two would both claim to own a workspace's subscription
    if (rzp.length > 0 && STRIPE_VARS.some((name) => env[name])) {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_KEY_ID'],
        message: 'Razorpay and Stripe cannot both be set: choose one payment provider',
      });
    }
  })
  .superRefine((env, ctx) => {
    // Half-configured billing would look enabled and fail at the first payment: refuse at startup
    const set = STRIPE_VARS.filter((name) => env[name]);
    if (set.length === 0 || set.length === STRIPE_VARS.length) return;
    for (const name of STRIPE_VARS) {
      if (!env[name]) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: `is required when ${set.join(' / ')} is set (billing needs all of ${STRIPE_VARS.join(', ')})`,
        });
      }
    }
  });

const RAZORPAY_VARS = [
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'RAZORPAY_PLAN_PRO',
] as const;
const STRIPE_VARS = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_PRO'] as const;

export type Env = Omit<z.infer<typeof envSchema>, 'LOG_LEVEL'> & {
  LOG_LEVEL: (typeof LOG_LEVELS)[number];
};

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Pure function: validates a set of environment variables and returns typed config.
 * Takes the source as an argument so tests never depend on the real process environment.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // `FOO=` in a .env file arrives as an empty string; treat it as "not set"
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ''),
  );

  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`),
    );
  }

  const env = result.data;
  const defaultLevel =
    env.NODE_ENV === 'test' ? 'silent' : env.NODE_ENV === 'production' ? 'info' : 'debug';
  return { ...env, LOG_LEVEL: env.LOG_LEVEL ?? defaultLevel };
}

/** Reads process.env at startup and exits with a readable message if it is invalid. */
export function loadEnv(): Env {
  try {
    return parseEnv(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`\n${err.message}\n\nCopy .env.example to .env and fix the values above.\n`);
      process.exit(1);
    }
    throw err;
  }
}
