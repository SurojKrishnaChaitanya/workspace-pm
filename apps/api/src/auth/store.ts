/**
 * The data the auth module needs, behind a small interface.
 * The real implementation uses MongoDB (mongo-store.ts); tests use an in-memory one.
 * Both must behave the same, and a shared contract test checks that they do.
 */

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  emailVerified: boolean;
  createdAt: Date;
}

export interface NewUser {
  email: string;
  name: string;
  passwordHash: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  /** The hash this session had before its last rotation, kept to detect a stolen token being replayed */
  previousTokenHash: string | null;
  expiresAt: Date;
  userAgent: string | null;
  ip: string | null;
}

export interface NewSession {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  userAgent?: string | undefined;
  ip?: string | undefined;
}

export type AuthTokenType = 'email_verification' | 'password_reset';

export interface AuthTokenRecord {
  id: string;
  userId: string;
  type: AuthTokenType;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface NewAuthToken {
  userId: string;
  type: AuthTokenType;
  tokenHash: string;
  expiresAt: Date;
}

/** A login at an outside provider (Google), tied to one of our users. */
export interface IdentityRecord {
  provider: string;
  /** The provider's own stable id for the person ("sub"). Never their email: emails change. */
  subject: string;
  userId: string;
}

export class IdentityTakenError extends Error {
  constructor() {
    super('This outside login is already linked');
    this.name = 'IdentityTakenError';
  }
}

export class EmailTakenError extends Error {
  constructor() {
    super('Email is already registered');
    this.name = 'EmailTakenError';
  }
}

export interface AuthStore {
  users: {
    /** Throws EmailTakenError if the email already exists. */
    create(input: NewUser): Promise<UserRecord>;
    findByEmail(email: string): Promise<UserRecord | null>;
    findById(id: string): Promise<UserRecord | null>;
    /** Several users in one call. Unknown ids are simply missing from the result. */
    findByIds(ids: string[]): Promise<UserRecord[]>;
    markEmailVerified(id: string): Promise<void>;
    updatePasswordHash(id: string, passwordHash: string): Promise<void>;
  };
  sessions: {
    create(input: NewSession): Promise<SessionRecord>;
    findByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
    findByPreviousTokenHash(tokenHash: string): Promise<SessionRecord | null>;
    /**
     * Swaps in a new token hash, but only if the session still has `currentHash`.
     * Returns null if someone else rotated it first. Must be atomic.
     */
    rotate(
      id: string,
      currentHash: string,
      next: { tokenHash: string; expiresAt: Date },
    ): Promise<SessionRecord | null>;
    deleteById(id: string): Promise<void>;
    deleteByTokenHash(tokenHash: string): Promise<void>;
    deleteAllForUser(userId: string): Promise<void>;
  };
  identities: {
    find(provider: string, subject: string): Promise<IdentityRecord | null>;
    /** Throws IdentityTakenError if this provider account is already linked (to anyone). */
    link(input: IdentityRecord): Promise<void>;
  };
  tokens: {
    create(input: NewAuthToken): Promise<void>;
    /**
     * Marks a token as used and returns it, but only if it exists, matches the type,
     * is unused and has not expired. Must be atomic, so a link can only work once.
     */
    consume(type: AuthTokenType, tokenHash: string, now: Date): Promise<AuthTokenRecord | null>;
    deleteAllForUser(userId: string, type: AuthTokenType): Promise<void>;
  };
}
