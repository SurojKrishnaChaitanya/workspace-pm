import { randomUUID } from 'node:crypto';
import { EmailTakenError, IdentityTakenError } from '../auth/store.js';
import type {
  AuthStore,
  AuthTokenRecord,
  IdentityRecord,
  SessionRecord,
  UserRecord,
} from '../auth/store.js';

/** An AuthStore that lives in memory. Used by tests so they need no database. */
export function createMemoryAuthStore(): AuthStore {
  const users = new Map<string, UserRecord>();
  const sessions = new Map<string, SessionRecord>();
  const tokens = new Map<string, AuthTokenRecord>();
  const identities = new Map<string, IdentityRecord>();

  // Hand out copies, like a real database does, so callers cannot change stored data by accident
  const copy = <T extends object>(value: T): T => ({ ...value });
  const findIn = <T>(map: Map<string, T>, predicate: (item: T) => boolean): T | null =>
    [...map.values()].find(predicate) ?? null;

  return {
    users: {
      async create(input) {
        if (findIn(users, (u) => u.email === input.email)) throw new EmailTakenError();
        const record: UserRecord = {
          id: randomUUID(),
          email: input.email,
          name: input.name,
          passwordHash: input.passwordHash,
          emailVerified: false,
          createdAt: new Date(),
        };
        users.set(record.id, record);
        return copy(record);
      },
      async findByEmail(email) {
        const found = findIn(users, (u) => u.email === email);
        return found ? copy(found) : null;
      },
      async findById(id) {
        const found = users.get(id);
        return found ? copy(found) : null;
      },
      async findByIds(ids) {
        return ids.flatMap((id) => {
          const found = users.get(id);
          return found ? [copy(found)] : [];
        });
      },
      async markEmailVerified(id) {
        const user = users.get(id);
        if (user) user.emailVerified = true;
      },
      async updatePasswordHash(id, passwordHash) {
        const user = users.get(id);
        if (user) user.passwordHash = passwordHash;
      },
    },

    sessions: {
      async create(input) {
        const record: SessionRecord = {
          id: randomUUID(),
          userId: input.userId,
          tokenHash: input.tokenHash,
          previousTokenHash: null,
          expiresAt: input.expiresAt,
          userAgent: input.userAgent ?? null,
          ip: input.ip ?? null,
        };
        sessions.set(record.id, record);
        return copy(record);
      },
      async findByTokenHash(tokenHash) {
        const found = findIn(sessions, (s) => s.tokenHash === tokenHash);
        return found ? copy(found) : null;
      },
      async findByPreviousTokenHash(tokenHash) {
        const found = findIn(sessions, (s) => s.previousTokenHash === tokenHash);
        return found ? copy(found) : null;
      },
      async rotate(id, currentHash, next) {
        const session = sessions.get(id);
        if (!session || session.tokenHash !== currentHash) return null;
        session.previousTokenHash = currentHash;
        session.tokenHash = next.tokenHash;
        session.expiresAt = next.expiresAt;
        return copy(session);
      },
      async deleteById(id) {
        sessions.delete(id);
      },
      async deleteByTokenHash(tokenHash) {
        for (const [id, s] of sessions) if (s.tokenHash === tokenHash) sessions.delete(id);
      },
      async deleteAllForUser(userId) {
        for (const [id, s] of sessions) if (s.userId === userId) sessions.delete(id);
      },
    },

    identities: {
      async find(provider, subject) {
        const found = identities.get(`${provider}:${subject}`);
        return found ? copy(found) : null;
      },
      async link(input) {
        const key = `${input.provider}:${input.subject}`;
        if (identities.has(key)) throw new IdentityTakenError();
        identities.set(key, copy(input));
      },
    },
    tokens: {
      async create(input) {
        const record: AuthTokenRecord = { id: randomUUID(), usedAt: null, ...input };
        tokens.set(record.id, record);
      },
      async consume(type, tokenHash, now) {
        const found = findIn(
          tokens,
          (t) =>
            t.type === type && t.tokenHash === tokenHash && t.usedAt === null && t.expiresAt > now,
        );
        if (!found) return null;
        found.usedAt = now;
        return copy(found);
      },
      async deleteAllForUser(userId, type) {
        for (const [id, t] of tokens) if (t.userId === userId && t.type === type) tokens.delete(id);
      },
    },
  };
}
