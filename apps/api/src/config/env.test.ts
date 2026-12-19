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
