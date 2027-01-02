import { describe, expect, it } from 'vitest';
import { ConfigError, parseEnv as parseEnvRaw } from './env.js';

const validUri = 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/taskhive?retryWrites=true';
const validSecret = 'a-long-random-secret-for-tests-0123456789';

// Every test below needs a valid secret, so add one unless a test sets its own
const parseEnv = (source: Record<string, string | undefined>) =>
  parseEnvRaw({ JWT_ACCESS_SECRET: validSecret, ...source });

describe('parseEnv', () => {
  it('applies defaults when only the required values are set', () => {
    const env = parseEnv({ MONGODB_URI: validUri });

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(4000);
    expect(env.CLIENT_URL).toBe('http://localhost:5173');
    expect(env.LOG_LEVEL).toBe('debug');
  });

  it('converts PORT from text to a number', () => {
    expect(parseEnv({ MONGODB_URI: validUri, PORT: '8080' }).PORT).toBe(8080);
  });

  it('chooses a sensible log level per environment', () => {
    expect(parseEnv({ MONGODB_URI: validUri, NODE_ENV: 'test' }).LOG_LEVEL).toBe('silent');
    expect(parseEnv({ MONGODB_URI: validUri, NODE_ENV: 'production' }).LOG_LEVEL).toBe('info');
    expect(parseEnv({ MONGODB_URI: validUri, LOG_LEVEL: 'warn' }).LOG_LEVEL).toBe('warn');
  });

  it('treats empty values like unset ones', () => {
    const env = parseEnv({ MONGODB_URI: validUri, REDIS_URL: '', PORT: '' });

    expect(env.REDIS_URL).toBeUndefined();
    expect(env.PORT).toBe(4000);
  });

  it('rejects a missing MONGODB_URI and names the variable', () => {
    expect(() => parseEnv({})).toThrow(ConfigError);
    expect(() => parseEnv({})).toThrow(/MONGODB_URI/);
  });

  it('rejects a connection string that still has placeholders', () => {
    const placeholder =
      'mongodb+srv://<db-user>:<db-password>@<cluster-host>.mongodb.net/taskhive?retryWrites=true';

    expect(() => parseEnv({ MONGODB_URI: placeholder })).toThrow(/placeholders/);
  });

  it('rejects a connection string with the wrong scheme', () => {
    expect(() => parseEnv({ MONGODB_URI: 'http://localhost:27017' })).toThrow(/mongodb/);
  });

  it('rejects an invalid port', () => {
    expect(() => parseEnv({ MONGODB_URI: validUri, PORT: '99999' })).toThrow(/PORT/);
    expect(() => parseEnv({ MONGODB_URI: validUri, PORT: 'abc' })).toThrow(/PORT/);
  });

  it('reports every problem at once, not just the first', () => {
    try {
      parseEnv({ PORT: 'abc' });
      expect.unreachable('parseEnv should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).problems).toHaveLength(2);
    }
  });
});

describe('email and worker settings', () => {
  it('prints emails in the terminal unless a Brevo key is given, and runs the worker', () => {
    const env = parseEnv({ MONGODB_URI: validUri });
    expect(env.BREVO_API_KEY).toBeUndefined();
    expect(env.RUN_WORKER).toBe(true);
    expect(env.MAIL_FROM_NAME).toBe('TaskHive');
  });

  it('accepts a Brevo key together with a sender address', () => {
    const env = parseEnv({
      MONGODB_URI: validUri,
      BREVO_API_KEY: 'xkeysib-abc',
      MAIL_FROM_EMAIL: 'noreply@example.com',
    });
    expect(env.BREVO_API_KEY).toBe('xkeysib-abc');
    expect(env.MAIL_FROM_EMAIL).toBe('noreply@example.com');
  });

  it('refuses a Brevo key without a sender address, with a clear message', () => {
    expect(() => parseEnv({ MONGODB_URI: validUri, BREVO_API_KEY: 'xkeysib-abc' })).toThrow(
      /MAIL_FROM_EMAIL.*required when BREVO_API_KEY is set/,
    );
  });

  it('refuses a sender that is not an email address', () => {
    expect(() => parseEnv({ MONGODB_URI: validUri, MAIL_FROM_EMAIL: 'not-an-email' })).toThrow(
      /MAIL_FROM_EMAIL/,
    );
  });

  it('turns the worker off with RUN_WORKER=false and rejects other spellings', () => {
    expect(parseEnv({ MONGODB_URI: validUri, RUN_WORKER: 'false' }).RUN_WORKER).toBe(false);
    expect(() => parseEnv({ MONGODB_URI: validUri, RUN_WORKER: 'no' })).toThrow(/RUN_WORKER/);
  });
});

describe('Redis and proxy settings', () => {
  it('works without Redis, and trusts no proxy by default', () => {
    const env = parseEnv({ MONGODB_URI: validUri });
    expect(env.REDIS_URL).toBeUndefined();
    expect(env.TRUST_PROXY).toBe(0);
  });

  it('accepts redis:// and rediss:// (TLS) addresses', () => {
    for (const url of ['redis://localhost:6379', 'rediss://default:secret@host.example.com:6379']) {
      expect(parseEnv({ MONGODB_URI: validUri, REDIS_URL: url }).REDIS_URL).toBe(url);
    }
  });

  it('rejects a Redis address of the wrong kind, such as an https:// REST URL', () => {
    expect(() => parseEnv({ MONGODB_URI: validUri, REDIS_URL: 'https://x.upstash.io' })).toThrow(
      /REDIS_URL.*redis:\/\/ or rediss:\/\//,
    );
  });

  it('reads how many proxies to trust, within sensible bounds', () => {
    expect(parseEnv({ MONGODB_URI: validUri, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(() => parseEnv({ MONGODB_URI: validUri, TRUST_PROXY: '-1' })).toThrow(/TRUST_PROXY/);
    expect(() => parseEnv({ MONGODB_URI: validUri, TRUST_PROXY: 'yes' })).toThrow(/TRUST_PROXY/);
    expect(() => parseEnv({ MONGODB_URI: validUri, TRUST_PROXY: '50' })).toThrow(/TRUST_PROXY/);
  });

  describe('Stripe billing settings', () => {
    const stripe = {
      STRIPE_SECRET_KEY: 'sk_test_made_up',
      STRIPE_WEBHOOK_SECRET: 'whsec_made_up',
      STRIPE_PRICE_PRO: 'price_made_up',
    };

    it('is optional: none set means billing is off', () => {
      const env = parseEnv({ MONGODB_URI: validUri });
      expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    });

    it('accepts all three together', () => {
      expect(parseEnv({ MONGODB_URI: validUri, ...stripe }).STRIPE_PRICE_PRO).toBe('price_made_up');
    });

    it('refuses a half-set configuration and names what is missing', () => {
      const partial = { ...stripe, STRIPE_WEBHOOK_SECRET: undefined };
      expect(() => parseEnv({ MONGODB_URI: validUri, ...partial })).toThrow(
        /STRIPE_WEBHOOK_SECRET/,
      );
    });

    it('refuses values of the wrong kind (e.g. a publishable key or a price name)', () => {
      expect(() =>
        parseEnv({ MONGODB_URI: validUri, ...stripe, STRIPE_SECRET_KEY: 'pk_test_abc' }),
      ).toThrow(/STRIPE_SECRET_KEY/);
      expect(() =>
        parseEnv({ MONGODB_URI: validUri, ...stripe, STRIPE_PRICE_PRO: 'Pro plan' }),
      ).toThrow(/STRIPE_PRICE_PRO/);
      expect(() =>
        parseEnv({ MONGODB_URI: validUri, ...stripe, STRIPE_WEBHOOK_SECRET: 'abc' }),
      ).toThrow(/STRIPE_WEBHOOK_SECRET/);
    });

    it('never puts the secret in the error message', () => {
      try {
        parseEnv({ MONGODB_URI: validUri, ...stripe, STRIPE_SECRET_KEY: 'pk_live_topsecretvalue' });
        expect.unreachable();
      } catch (err) {
        expect(String(err)).not.toContain('topsecretvalue');
      }
    });
  });

  describe('Google login settings', () => {
    const google = {
      GOOGLE_CLIENT_ID: 'made-up-client-id.apps',
      GOOGLE_CLIENT_SECRET: 'made-up-secret-value',
    };

    it('is optional, and accepts both together', () => {
      expect(parseEnv({ MONGODB_URI: validUri }).GOOGLE_CLIENT_ID).toBeUndefined();
      expect(parseEnv({ MONGODB_URI: validUri, ...google }).GOOGLE_CLIENT_ID).toBe(
        google.GOOGLE_CLIENT_ID,
      );
    });

    it('refuses only one of the two', () => {
      expect(() =>
        parseEnv({ MONGODB_URI: validUri, GOOGLE_CLIENT_ID: google.GOOGLE_CLIENT_ID }),
      ).toThrow(/GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/);
      expect(() =>
        parseEnv({ MONGODB_URI: validUri, GOOGLE_CLIENT_SECRET: google.GOOGLE_CLIENT_SECRET }),
      ).toThrow(/GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/);
    });
  });

  describe('Razorpay billing settings', () => {
    const razorpay = {
      RAZORPAY_KEY_ID: 'rzp_test_madeup',
      RAZORPAY_KEY_SECRET: 'made-up-key-secret',
      RAZORPAY_WEBHOOK_SECRET: 'made-up-webhook-secret',
      RAZORPAY_PLAN_PRO: 'plan_madeupplan0001',
    };

    it('accepts all four together, or none', () => {
      expect(parseEnv({ MONGODB_URI: validUri, ...razorpay }).RAZORPAY_PLAN_PRO).toBe(
        razorpay.RAZORPAY_PLAN_PRO,
      );
      expect(parseEnv({ MONGODB_URI: validUri }).RAZORPAY_KEY_ID).toBeUndefined();
    });

    it('refuses a half-set configuration and names what is missing', () => {
      const partial = { ...razorpay, RAZORPAY_PLAN_PRO: undefined };
      expect(() => parseEnv({ MONGODB_URI: validUri, ...partial })).toThrow(/RAZORPAY_PLAN_PRO/);
    });

    it('refuses values of the wrong kind', () => {
      expect(() =>
        parseEnv({ MONGODB_URI: validUri, ...razorpay, RAZORPAY_KEY_ID: 'key_123' }),
      ).toThrow(/RAZORPAY_KEY_ID/);
      expect(() =>
        parseEnv({ MONGODB_URI: validUri, ...razorpay, RAZORPAY_PLAN_PRO: 'pro' }),
      ).toThrow(/RAZORPAY_PLAN_PRO/);
    });

    it('refuses Razorpay and Stripe together', () => {
      expect(() =>
        parseEnv({
          MONGODB_URI: validUri,
          ...razorpay,
          STRIPE_SECRET_KEY: 'sk_test_made_up',
          STRIPE_WEBHOOK_SECRET: 'whsec_made_up',
          STRIPE_PRICE_PRO: 'price_made_up',
        }),
      ).toThrow(/choose one payment provider/);
    });

    it('never puts a secret in the error', () => {
      try {
        parseEnv({ MONGODB_URI: validUri, ...razorpay, RAZORPAY_KEY_ID: 'bad-topsecretvalue' });
        expect.unreachable();
      } catch (err) {
        expect(String(err)).not.toContain('topsecretvalue');
      }
    });
  });
});
