import { describe, expect, it } from 'vitest';
import { UnauthenticatedError } from '../lib/errors.js';
import { generateOpaqueToken, hashToken, signAccessToken, verifyAccessToken } from './tokens.js';

const secret = 'test-secret-for-signing-tokens-0123456789';
const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('opaque tokens', () => {
  it('are unique, and the stored hash is not the token', () => {
    const a = generateOpaqueToken();
    const b = generateOpaqueToken();

    expect(a.token).not.toBe(b.token);
    expect(a.token.length).toBeGreaterThanOrEqual(40);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).not.toContain(a.token);
  });

  it('hash the same way every time', () => {
    const { token, hash } = generateOpaqueToken();

    expect(hashToken(token)).toBe(hash);
  });
});

describe('access tokens', () => {
  it('carry the user id and verify with the right secret', async () => {
    const token = await signAccessToken(secret, 'user-123', 900);

    expect(await verifyAccessToken(secret, token)).toEqual({ userId: 'user-123' });
  });

  it('stop working when they expire', async () => {
    const issued = new Date('2026-01-01T00:00:00Z');
    const token = await signAccessToken(secret, 'user-123', 900, issued);

    const justBefore = new Date(issued.getTime() + 899_000);
    const justAfter = new Date(issued.getTime() + 901_000);

    expect(await verifyAccessToken(secret, token, justBefore)).toEqual({ userId: 'user-123' });
    await expect(verifyAccessToken(secret, token, justAfter)).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
  });

  it('are rejected when signed with a different secret', async () => {
    const token = await signAccessToken('another-secret-another-secret-123456', 'user-123', 900);

    await expect(verifyAccessToken(secret, token)).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it('are rejected when the payload is tampered with', async () => {
    const token = await signAccessToken(secret, 'user-123', 900);
    const [header, , signature] = token.split('.');
    const forgedPayload = base64url({ sub: 'someone-else', iss: 'taskhive', aud: 'taskhive-api' });

    await expect(
      verifyAccessToken(secret, `${header}.${forgedPayload}.${signature}`),
    ).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it('are rejected when they claim to need no signature (alg: none)', async () => {
    const unsigned = `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url({
      sub: 'admin',
      iss: 'taskhive',
      aud: 'taskhive-api',
      exp: Math.floor(Date.now() / 1000) + 900,
    })}.`;

    await expect(verifyAccessToken(secret, unsigned)).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it('are rejected when they are garbage', async () => {
    await expect(verifyAccessToken(secret, 'garbage')).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(verifyAccessToken(secret, '')).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});
