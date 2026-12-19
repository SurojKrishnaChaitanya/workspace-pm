import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const MONGODB_URI = 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/taskhive?retryWrites=true';

describe('JWT_ACCESS_SECRET', () => {
  it('is required', () => {
    expect(() => parseEnv({ MONGODB_URI })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('must be at least 32 characters', () => {
    expect(() => parseEnv({ MONGODB_URI, JWT_ACCESS_SECRET: 'too-short' })).toThrow(
      /at least 32 characters/,
    );
  });

  it('cannot be the placeholder copied from .env.example', () => {
    expect(() =>
      parseEnv({ MONGODB_URI, JWT_ACCESS_SECRET: 'replace-me-with-a-long-random-string' }),
    ).toThrow(/placeholder/);
  });

  it('is accepted when it is long and real', () => {
    const secret = 'f3a9c1d27b8e4056a1d2c3b4e5f60718293a4b5c6d7e8f90';

    expect(parseEnv({ MONGODB_URI, JWT_ACCESS_SECRET: secret }).JWT_ACCESS_SECRET).toBe(secret);
  });
});
