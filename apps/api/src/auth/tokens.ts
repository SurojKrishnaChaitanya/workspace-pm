import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { UnauthenticatedError } from '../lib/errors.js';

const ISSUER = 'taskhive';
const AUDIENCE = 'taskhive-api';

const signingKey = (secret: string) => new TextEncoder().encode(secret);

/** SHA-256 of a token. Only hashes are stored, so a leaked database cannot be used to log in. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * A random, unguessable token (for refresh sessions and emailed links).
 * Give `token` to the user and store only `hash`.
 */
export function generateOpaqueToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

/**
 * Short-lived access token. It carries only the user id; what the user may do
 * is decided per workspace from their membership, never from the token.
 */
export function signAccessToken(
  secret: string,
  userId: string,
  ttlSeconds: number,
  now: Date = new Date(),
): Promise<string> {
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + ttlSeconds)
    .sign(signingKey(secret));
}

export async function verifyAccessToken(
  secret: string,
  token: string,
  now: Date = new Date(),
): Promise<{ userId: string }> {
  try {
    const { payload } = await jwtVerify(token, signingKey(secret), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256'],
      currentDate: now,
    });
    if (!payload.sub) throw new Error('Token has no subject');
    return { userId: payload.sub };
  } catch {
    // Expired, tampered, wrong key: the caller does not need to know which
    throw new UnauthenticatedError('Invalid or expired session');
  }
}
