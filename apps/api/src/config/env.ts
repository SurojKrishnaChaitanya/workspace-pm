import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const envSchema = z.object({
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
  // Not used until Phase 3 (queues, caching, rate limiting)
  REDIS_URL: z.string().optional(),
});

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
