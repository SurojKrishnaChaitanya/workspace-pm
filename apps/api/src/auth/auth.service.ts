import { randomBytes } from 'node:crypto';
import type { PublicUser, SignupInput } from '@app/shared';
import { BadRequestError, ConflictError, UnauthenticatedError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  EMAIL_VERIFICATION_TTL_SECONDS,
  PASSWORD_RESET_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from './constants.js';
import { passwordResetEmail, verificationEmail } from './emails.js';
import type { Mailer } from './mailer.js';
import type { PasswordHasher } from './password.js';
import type { ExternalClaims } from './oidc.js';
import { EmailTakenError, IdentityTakenError } from './store.js';
import type { AuthStore, AuthTokenType, UserRecord } from './store.js';
import { generateOpaqueToken, hashToken, signAccessToken, verifyAccessToken } from './tokens.js';

export interface AuthServiceDeps {
  store: AuthStore;
  hasher: PasswordHasher;
  mailer: Mailer;
  logger: Logger;
  env: { JWT_ACCESS_SECRET: string; CLIENT_URL: string };
  /** Injectable clock, so tests can move time forward */
  now?: () => Date;
}

export interface RequestMeta {
  userAgent?: string | undefined;
  ip?: string | undefined;
}

/** The result of logging in, signing up or refreshing. The route sets the two tokens as cookies. */
export interface AuthSession {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

/** Why an outside sign-in was not accepted. These codes go to the login page as ?sso_error=. */
export type SsoFailure = 'email_not_verified' | 'unverified_account' | 'failed';

export class SsoError extends Error {
  constructor(readonly reason: SsoFailure) {
    super(`SSO refused: ${reason}`);
    this.name = 'SsoError';
  }
}

export type AuthService = ReturnType<typeof createAuthService>;

function toPublicUser(user: UserRecord): PublicUser {
  return { id: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified };
}

export function createAuthService(deps: AuthServiceDeps) {
  const { store, hasher, mailer, logger, env } = deps;
  const now = deps.now ?? (() => new Date());
  const addSeconds = (date: Date, seconds: number) => new Date(date.getTime() + seconds * 1000);

  // Checking a password for an unknown email still costs one full hash, so response
  // time does not reveal which emails have accounts.
  let dummyHash: Promise<string> | undefined;
  const getDummyHash = () => (dummyHash ??= hasher.hash(randomBytes(16).toString('hex')));

  async function issueSession(user: UserRecord, meta: RequestMeta): Promise<AuthSession> {
    const issuedAt = now();
    const refresh = generateOpaqueToken();

    await store.sessions.create({
      userId: user.id,
      tokenHash: refresh.hash,
      expiresAt: addSeconds(issuedAt, REFRESH_TOKEN_TTL_SECONDS),
      userAgent: meta.userAgent,
      ip: meta.ip,
    });

    const accessToken = await signAccessToken(
      env.JWT_ACCESS_SECRET,
      user.id,
      ACCESS_TOKEN_TTL_SECONDS,
      issuedAt,
    );

    return { user: toPublicUser(user), accessToken, refreshToken: refresh.token };
  }

  /** Creates a fresh single-use token for the user and emails them the link. */
  async function sendTokenEmail(user: UserRecord, type: AuthTokenType): Promise<void> {
    // Only the newest link works
    await store.tokens.deleteAllForUser(user.id, type);

    const { token, hash } = generateOpaqueToken();
    const ttl =
      type === 'email_verification' ? EMAIL_VERIFICATION_TTL_SECONDS : PASSWORD_RESET_TTL_SECONDS;
    await store.tokens.create({
      userId: user.id,
      type,
      tokenHash: hash,
      expiresAt: addSeconds(now(), ttl),
    });

    const url = new URL(
      type === 'email_verification' ? '/verify-email' : '/reset-password',
      env.CLIENT_URL,
    );
    url.searchParams.set('token', token);

    const content =
      type === 'email_verification'
        ? verificationEmail(user.name, url.toString())
        : passwordResetEmail(user.name, url.toString());

    await mailer.send({ to: user.email, ...content });
  }

  return {
    async signup(input: SignupInput, meta: RequestMeta): Promise<AuthSession> {
      const passwordHash = await hasher.hash(input.password);

      let user: UserRecord;
      try {
        user = await store.users.create({
          email: input.email,
          name: input.name,
          passwordHash,
        });
      } catch (err) {
        if (err instanceof EmailTakenError) {
          throw new ConflictError('An account with this email already exists');
        }
        throw err;
      }

      // A failed email must not undo a successful signup; the user can ask for another one
      await sendTokenEmail(user, 'email_verification').catch((err: unknown) => {
        logger.error({ err, userId: user.id }, 'Could not send verification email');
      });

      return issueSession(user, meta);
    },

    /**
     * Signs in a person the outside provider has already identified.
     * 1. Known provider account: that user.
     * 2. Else an account with the same email: linked ONLY if the provider vouches for the email
     *    and that account's email is verified too. (An unverified account could have been made
     *    by someone else with the victim's address and a password they know.)
     * 3. Else a new account, already verified, with a password nobody knows (they can set one
     *    with "forgot password").
     */
    async loginWithIdentity(claims: ExternalClaims, meta: RequestMeta): Promise<AuthSession> {
      if (!claims.emailVerified) throw new SsoError('email_not_verified');

      const linked = await store.identities.find(claims.provider, claims.subject);
      if (linked) {
        const user = await store.users.findById(linked.userId);
        if (!user) throw new SsoError('failed');
        return issueSession(user, meta);
      }

      const link = async (user: UserRecord) => {
        try {
          await store.identities.link({
            provider: claims.provider,
            subject: claims.subject,
            userId: user.id,
          });
        } catch (err) {
          // Two sign-ins at once for the same person: the other one won, which is fine
          if (!(err instanceof IdentityTakenError)) throw err;
        }
      };

      const existing = await store.users.findByEmail(claims.email);
      if (existing) {
        if (!existing.emailVerified) throw new SsoError('unverified_account');
        await link(existing);
        return issueSession(existing, meta);
      }

      let user: UserRecord;
      try {
        user = await store.users.create({
          email: claims.email,
          name: (claims.name ?? claims.email.split('@')[0] ?? 'User').slice(0, 80),
          passwordHash: await hasher.hash(randomBytes(32).toString('hex')),
        });
      } catch (err) {
        if (err instanceof EmailTakenError) throw new SsoError('failed');
        throw err;
      }
      await store.users.markEmailVerified(user.id);
      await link(user);
      return issueSession({ ...user, emailVerified: true }, meta);
    },

    async login(input: { email: string; password: string }, meta: RequestMeta) {
      const user = await store.users.findByEmail(input.email);
      const passwordOk = await hasher.verify(
        input.password,
        user?.passwordHash ?? (await getDummyHash()),
      );

      // One message for both cases, so the response never says which one was wrong
      if (!user || !passwordOk) throw new UnauthenticatedError('Invalid email or password');

      return issueSession(user, meta);
    },

    /**
     * Swaps a refresh token for a new one (rotation). If an old, already-replaced token
     * shows up again, someone is replaying a stolen copy, so the whole session is revoked.
     */
    async refresh(refreshToken: string): Promise<AuthSession> {
      const currentHash = hashToken(refreshToken);
      const session = await store.sessions.findByTokenHash(currentHash);

      if (!session) {
        const replayed = await store.sessions.findByPreviousTokenHash(currentHash);
        if (replayed) {
          await store.sessions.deleteById(replayed.id);
          logger.warn({ userId: replayed.userId }, 'Refresh token reuse detected; session revoked');
        }
        throw new UnauthenticatedError('Invalid session');
      }

      const issuedAt = now();
      if (session.expiresAt <= issuedAt) {
        await store.sessions.deleteById(session.id);
        throw new UnauthenticatedError('Session expired');
      }

      const user = await store.users.findById(session.userId);
      if (!user) {
        await store.sessions.deleteById(session.id);
        throw new UnauthenticatedError('Invalid session');
      }

      const next = generateOpaqueToken();
      const rotated = await store.sessions.rotate(session.id, currentHash, {
        tokenHash: next.hash,
        expiresAt: addSeconds(issuedAt, REFRESH_TOKEN_TTL_SECONDS),
      });
      // Lost a race with another refresh using the same token
      if (!rotated) throw new UnauthenticatedError('Invalid session');

      const accessToken = await signAccessToken(
        env.JWT_ACCESS_SECRET,
        user.id,
        ACCESS_TOKEN_TTL_SECONDS,
        issuedAt,
      );

      return { user: toPublicUser(user), accessToken, refreshToken: next.token };
    },

    async logout(refreshToken: string | undefined): Promise<void> {
      if (refreshToken) await store.sessions.deleteByTokenHash(hashToken(refreshToken));
    },

    /** Checks an access token. Stateless: no database call. */
    authenticate(accessToken: string): Promise<{ userId: string }> {
      return verifyAccessToken(env.JWT_ACCESS_SECRET, accessToken, now());
    },

    async getUser(userId: string): Promise<PublicUser | null> {
      const user = await store.users.findById(userId);
      return user ? toPublicUser(user) : null;
    },

    /** Several users at once (for lists of members). Unknown ids are left out. */
    async getUsers(userIds: string[]): Promise<PublicUser[]> {
      const users = await store.users.findByIds(userIds);
      return users.map(toPublicUser);
    },

    async verifyEmail(token: string): Promise<void> {
      const record = await store.tokens.consume('email_verification', hashToken(token), now());
      if (!record) throw new BadRequestError('This verification link is invalid or has expired');
      await store.users.markEmailVerified(record.userId);
    },

    async resendVerification(userId: string): Promise<void> {
      const user = await store.users.findById(userId);
      if (!user) throw new UnauthenticatedError();
      if (user.emailVerified) return;
      await sendTokenEmail(user, 'email_verification');
    },

    /**
     * Starts a password reset. It always looks the same from outside (and returns before the
     * work is done), so nobody can use it to discover which emails have accounts.
     * The returned promise never rejects; tests can await it.
     */
    forgotPassword(email: string): Promise<void> {
      return (async () => {
        const user = await store.users.findByEmail(email);
        if (user) await sendTokenEmail(user, 'password_reset');
      })().catch((err: unknown) => {
        logger.error({ err }, 'Password reset email failed');
      });
    },

    async resetPassword(token: string, newPassword: string): Promise<void> {
      const record = await store.tokens.consume('password_reset', hashToken(token), now());
      if (!record) throw new BadRequestError('This reset link is invalid or has expired');

      await store.users.updatePasswordHash(record.userId, await hasher.hash(newPassword));
      // Anyone logged in with the old password, including an attacker, is signed out
      await store.sessions.deleteAllForUser(record.userId);
    },
  };
}
