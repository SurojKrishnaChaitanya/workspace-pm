import { beforeEach, describe, expect, it } from 'vitest';
import { EmailTakenError, IdentityTakenError } from '../auth/store.js';
import type { AuthStore } from '../auth/store.js';

export interface ContractContext {
  store: AuthStore;
  /** An id in the right format for this store, but that matches nothing */
  unknownId: string;
}

const inOneMinute = () => new Date(Date.now() + 60_000);
const oneMinuteAgo = () => new Date(Date.now() - 60_000);

/**
 * The behaviour every AuthStore must have. It runs against the in-memory store always,
 * and against the real MongoDB store when TEST_MONGODB_URI is set, so the two cannot drift apart.
 */
export function describeAuthStoreContract(name: string, setup: () => Promise<ContractContext>) {
  describe(`${name} follows the AuthStore contract`, () => {
    let ctx: ContractContext;
    let store: AuthStore;

    beforeEach(async () => {
      ctx = await setup();
      store = ctx.store;
    });

    const makeUser = (email = 'asha@example.com') =>
      store.users.create({ email, name: 'Asha', passwordHash: 'hash-1' });

    describe('users', () => {
      it('creates a user and finds it by email and by id', async () => {
        const created = await makeUser();

        expect(created).toMatchObject({
          email: 'asha@example.com',
          name: 'Asha',
          passwordHash: 'hash-1',
          emailVerified: false,
        });
        expect(created.createdAt).toBeInstanceOf(Date);
        expect(await store.users.findByEmail('asha@example.com')).toMatchObject({ id: created.id });
        expect(await store.users.findById(created.id)).toMatchObject({ email: created.email });
      });

      it('finds several users at once and leaves out unknown ids', async () => {
        const first = await makeUser('one@example.com');
        const second = await makeUser('two@example.com');

        const found = await store.users.findByIds([first.id, ctx.unknownId, second.id]);

        expect(found.map((u) => u.id).sort()).toEqual([first.id, second.id].sort());
        expect(await store.users.findByIds([])).toEqual([]);
        expect(await store.users.findByIds(['not-an-id'])).toEqual([]);
      });

      it('returns null for users that do not exist', async () => {
        expect(await store.users.findByEmail('nobody@example.com')).toBeNull();
        expect(await store.users.findById(ctx.unknownId)).toBeNull();
      });

      it('refuses a second account with the same email', async () => {
        await makeUser();

        await expect(makeUser()).rejects.toBeInstanceOf(EmailTakenError);
      });

      it('marks an email as verified', async () => {
        const user = await makeUser();
        await store.users.markEmailVerified(user.id);

        expect((await store.users.findById(user.id))?.emailVerified).toBe(true);
      });

      it('replaces the password hash', async () => {
        const user = await makeUser();
        await store.users.updatePasswordHash(user.id, 'hash-2');

        expect((await store.users.findById(user.id))?.passwordHash).toBe('hash-2');
      });
    });

    describe('sessions', () => {
      const newSession = (userId: string, tokenHash: string) =>
        store.sessions.create({
          userId,
          tokenHash,
          expiresAt: inOneMinute(),
          userAgent: 'test-agent',
          ip: '127.0.0.1',
        });

      it('creates a session and finds it by token hash', async () => {
        const user = await makeUser();
        const session = await newSession(user.id, 'hash-a');

        expect(session).toMatchObject({
          userId: user.id,
          tokenHash: 'hash-a',
          previousTokenHash: null,
          userAgent: 'test-agent',
          ip: '127.0.0.1',
        });
        expect(await store.sessions.findByTokenHash('hash-a')).toMatchObject({ id: session.id });
        expect(await store.sessions.findByTokenHash('other')).toBeNull();
      });

      it('rotates the token and remembers the previous one', async () => {
        const user = await makeUser();
        const session = await newSession(user.id, 'hash-a');
        const expiresAt = new Date(Date.now() + 120_000);

        const rotated = await store.sessions.rotate(session.id, 'hash-a', {
          tokenHash: 'hash-b',
          expiresAt,
        });

        expect(rotated).toMatchObject({ tokenHash: 'hash-b', previousTokenHash: 'hash-a' });
        expect(await store.sessions.findByTokenHash('hash-a')).toBeNull();
        expect(await store.sessions.findByTokenHash('hash-b')).toMatchObject({ id: session.id });
        expect(await store.sessions.findByPreviousTokenHash('hash-a')).toMatchObject({
          id: session.id,
        });
      });

      it('refuses to rotate from a stale hash', async () => {
        const user = await makeUser();
        const session = await newSession(user.id, 'hash-a');
        await store.sessions.rotate(session.id, 'hash-a', {
          tokenHash: 'hash-b',
          expiresAt: inOneMinute(),
        });

        const second = await store.sessions.rotate(session.id, 'hash-a', {
          tokenHash: 'hash-c',
          expiresAt: inOneMinute(),
        });

        expect(second).toBeNull();
        expect(await store.sessions.findByTokenHash('hash-b')).not.toBeNull();
      });

      it('deletes by id and by token hash', async () => {
        const user = await makeUser();
        const first = await newSession(user.id, 'hash-a');
        await newSession(user.id, 'hash-b');

        await store.sessions.deleteById(first.id);
        await store.sessions.deleteByTokenHash('hash-b');

        expect(await store.sessions.findByTokenHash('hash-a')).toBeNull();
        expect(await store.sessions.findByTokenHash('hash-b')).toBeNull();
      });

      it("deletes all of one user's sessions and leaves other users alone", async () => {
        const asha = await makeUser();
        const ravi = await makeUser('ravi@example.com');
        await newSession(asha.id, 'asha-1');
        await newSession(asha.id, 'asha-2');
        await newSession(ravi.id, 'ravi-1');

        await store.sessions.deleteAllForUser(asha.id);

        expect(await store.sessions.findByTokenHash('asha-1')).toBeNull();
        expect(await store.sessions.findByTokenHash('asha-2')).toBeNull();
        expect(await store.sessions.findByTokenHash('ravi-1')).not.toBeNull();
      });
    });

    describe('outside identities', () => {
      it('finds a linked identity by provider and subject, and nothing else', async () => {
        const user = await makeUser();
        expect(await store.identities.find('google', 'sub-1')).toBeNull();
        await store.identities.link({ provider: 'google', subject: 'sub-1', userId: user.id });
        expect(await store.identities.find('google', 'sub-1')).toEqual({
          provider: 'google',
          subject: 'sub-1',
          userId: user.id,
        });
        expect(await store.identities.find('google', 'sub-2')).toBeNull();
        expect(await store.identities.find('other', 'sub-1')).toBeNull();
      });

      it('lets one person link two providers, but a provider account only once', async () => {
        const a = await makeUser('a@example.com');
        const b = await makeUser('b@example.com');
        await store.identities.link({ provider: 'google', subject: 'sub-1', userId: a.id });
        await store.identities.link({ provider: 'other', subject: 'sub-1', userId: a.id });
        await expect(
          store.identities.link({ provider: 'google', subject: 'sub-1', userId: b.id }),
        ).rejects.toBeInstanceOf(IdentityTakenError);
        expect((await store.identities.find('google', 'sub-1'))?.userId).toBe(a.id);
      });
    });

    describe('single-use tokens', () => {
      const newToken = (userId: string, tokenHash: string, expiresAt = inOneMinute()) =>
        store.tokens.create({ userId, type: 'password_reset', tokenHash, expiresAt });

      it('can be consumed once, and only once', async () => {
        const user = await makeUser();
        await newToken(user.id, 'tok-1');

        const first = await store.tokens.consume('password_reset', 'tok-1', new Date());
        const second = await store.tokens.consume('password_reset', 'tok-1', new Date());

        expect(first).toMatchObject({ userId: user.id, type: 'password_reset' });
        expect(second).toBeNull();
      });

      it('cannot be consumed after it expires', async () => {
        const user = await makeUser();
        await newToken(user.id, 'tok-old', oneMinuteAgo());

        expect(await store.tokens.consume('password_reset', 'tok-old', new Date())).toBeNull();
      });

      it('cannot be consumed as a different type', async () => {
        const user = await makeUser();
        await newToken(user.id, 'tok-1');

        expect(await store.tokens.consume('email_verification', 'tok-1', new Date())).toBeNull();
        expect(await store.tokens.consume('password_reset', 'tok-1', new Date())).not.toBeNull();
      });

      it('lets only one of two simultaneous attempts succeed', async () => {
        const user = await makeUser();
        await newToken(user.id, 'tok-race');

        const results = await Promise.all([
          store.tokens.consume('password_reset', 'tok-race', new Date()),
          store.tokens.consume('password_reset', 'tok-race', new Date()),
        ]);

        expect(results.filter((r) => r !== null)).toHaveLength(1);
      });

      it("deletes a user's tokens of one type only", async () => {
        const user = await makeUser();
        await newToken(user.id, 'reset-1');
        await store.tokens.create({
          userId: user.id,
          type: 'email_verification',
          tokenHash: 'verify-1',
          expiresAt: inOneMinute(),
        });

        await store.tokens.deleteAllForUser(user.id, 'password_reset');

        expect(await store.tokens.consume('password_reset', 'reset-1', new Date())).toBeNull();
        expect(
          await store.tokens.consume('email_verification', 'verify-1', new Date()),
        ).not.toBeNull();
      });
    });
  });
}
