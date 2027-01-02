import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { AuthTokenModel, IdentityModel, SessionModel, UserModel } from './models.js';
import type { AuthTokenDoc, SessionDoc, UserDoc } from './models.js';
import { EmailTakenError, IdentityTakenError } from './store.js';
import type { AuthStore, AuthTokenRecord, SessionRecord, UserRecord } from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toUser(doc: WithId<UserDoc>): UserRecord {
  return {
    id: doc._id.toString(),
    email: doc.email,
    name: doc.name,
    passwordHash: doc.passwordHash,
    emailVerified: doc.emailVerified,
    createdAt: doc.createdAt,
  };
}

function toSession(doc: WithId<SessionDoc>): SessionRecord {
  return {
    id: doc._id.toString(),
    userId: doc.userId.toString(),
    tokenHash: doc.tokenHash,
    previousTokenHash: doc.previousTokenHash ?? null,
    expiresAt: doc.expiresAt,
    userAgent: doc.userAgent ?? null,
    ip: doc.ip ?? null,
  };
}

function toAuthToken(doc: WithId<AuthTokenDoc>): AuthTokenRecord {
  return {
    id: doc._id.toString(),
    userId: doc.userId.toString(),
    type: doc.type,
    tokenHash: doc.tokenHash,
    expiresAt: doc.expiresAt,
    usedAt: doc.usedAt ?? null,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 11000;
}

/**
 * Creates the collections and builds their indexes (unique email, token hashes, expiry).
 * Call once after connecting, before serving requests.
 */
export async function initAuthModels(): Promise<void> {
  await Promise.all([
    UserModel.init(),
    SessionModel.init(),
    AuthTokenModel.init(),
    IdentityModel.init(),
  ]);
}

export function createMongoAuthStore(): AuthStore {
  return {
    users: {
      async create(input) {
        try {
          const doc = await UserModel.create(input);
          return toUser(doc.toObject() as WithId<UserDoc>);
        } catch (err) {
          // The unique index is the real guard: two simultaneous signups cannot both win
          if (isDuplicateKeyError(err)) throw new EmailTakenError();
          throw err;
        }
      },

      async findByEmail(email) {
        const doc = await UserModel.findOne({ email }).lean<WithId<UserDoc>>();
        return doc ? toUser(doc) : null;
      },

      async findById(id) {
        const doc = await UserModel.findById(id).lean<WithId<UserDoc>>();
        return doc ? toUser(doc) : null;
      },

      async findByIds(ids) {
        const valid = ids.filter((id) => mongoose.isValidObjectId(id));
        if (valid.length === 0) return [];
        const docs = await UserModel.find({ _id: { $in: valid } }).lean<WithId<UserDoc>[]>();
        return docs.map(toUser);
      },

      async markEmailVerified(id) {
        await UserModel.updateOne({ _id: id }, { $set: { emailVerified: true } });
      },

      async updatePasswordHash(id, passwordHash) {
        await UserModel.updateOne({ _id: id }, { $set: { passwordHash } });
      },
    },

    sessions: {
      async create(input) {
        const doc = await SessionModel.create({
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          userAgent: input.userAgent ?? null,
          ip: input.ip ?? null,
        });
        return toSession(doc.toObject() as WithId<SessionDoc>);
      },

      async findByTokenHash(tokenHash) {
        const doc = await SessionModel.findOne({ tokenHash }).lean<WithId<SessionDoc>>();
        return doc ? toSession(doc) : null;
      },

      async findByPreviousTokenHash(tokenHash) {
        const doc = await SessionModel.findOne({ previousTokenHash: tokenHash }).lean<
          WithId<SessionDoc>
        >();
        return doc ? toSession(doc) : null;
      },

      async rotate(id, currentHash, next) {
        // The filter on tokenHash makes this atomic: only one concurrent caller can match
        const doc = await SessionModel.findOneAndUpdate(
          { _id: id, tokenHash: currentHash },
          {
            $set: {
              tokenHash: next.tokenHash,
              previousTokenHash: currentHash,
              expiresAt: next.expiresAt,
            },
          },
          { returnDocument: 'after' },
        ).lean<WithId<SessionDoc>>();
        return doc ? toSession(doc) : null;
      },

      async deleteById(id) {
        await SessionModel.deleteOne({ _id: id });
      },

      async deleteByTokenHash(tokenHash) {
        await SessionModel.deleteOne({ tokenHash });
      },

      async deleteAllForUser(userId) {
        await SessionModel.deleteMany({ userId });
      },
    },

    identities: {
      async find(provider, subject) {
        const doc = await IdentityModel.findOne({ provider, subject }).lean();
        return doc ? { provider, subject, userId: doc.userId.toString() } : null;
      },

      async link(input) {
        try {
          await IdentityModel.create(input);
        } catch (err) {
          if (isDuplicateKeyError(err)) throw new IdentityTakenError();
          throw err;
        }
      },
    },

    tokens: {
      async create(input) {
        await AuthTokenModel.create(input);
      },

      async consume(type, tokenHash, now) {
        // One atomic step: find an unused, unexpired token and mark it used
        const doc = await AuthTokenModel.findOneAndUpdate(
          { type, tokenHash, usedAt: null, expiresAt: { $gt: now } },
          { $set: { usedAt: now } },
          { returnDocument: 'after' },
        ).lean<WithId<AuthTokenDoc>>();
        return doc ? toAuthToken(doc) : null;
      },

      async deleteAllForUser(userId, type) {
        await AuthTokenModel.deleteMany({ userId, type });
      },
    },
  };
}
