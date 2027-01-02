import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeAuditStoreContract } from '../test/audit-store-contract.js';
import { runWithTenant } from '../tenancy/context.js';
import { runAsSystem } from '../tenancy/system.js';
import { AuditEventModel } from './models.js';
import { createMongoAuditStore, initAuditModels } from './mongo-store.js';

/**
 * Runs the AuditStore contract against a real MongoDB, with the real tenant plugin.
 * Skipped unless TEST_MONGODB_URI is set. Use a SEPARATE database whose name contains "test"
 * (e.g. taskhive_test): the tests empty the audit collection before every test.
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB audit store (real database)', () => {
  beforeAll(async () => {
    await mongoose.connect(uri as string, { serverSelectionTimeoutMS: 10_000 });

    const database = mongoose.connection.name;
    if (!database.toLowerCase().includes('test')) {
      await mongoose.disconnect();
      throw new Error(
        `Refusing to run: database "${database}" does not look like a test database. ` +
          'Put "test" in its name (e.g. taskhive_test) so real data is never wiped.',
      );
    }

    await initAuditModels();
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  const id = () => new mongoose.Types.ObjectId().toString();

  describeAuditStoreContract('MongoDB audit store', async () => {
    await runAsSystem('empty the test collection between tests', async () => {
      await AuditEventModel.deleteMany({});
    });
    return {
      store: createMongoAuditStore(),
      tenantA: id(),
      tenantB: id(),
      user: id(),
      otherUser: id(),
      newId: id,
    };
  });

  describe('append-only', () => {
    const tenantId = id();
    const user = id();
    const asTenant = <T>(fn: () => Promise<T>) =>
      runWithTenant({ tenantId, userId: user, role: 'owner' }, fn);

    it('refuses to update or delete events from request code', async () => {
      const store = createMongoAuditStore();
      await asTenant(() =>
        store.append({
          action: 'project.created',
          actorId: user,
          actorRole: 'owner',
          target: { type: 'project', id: 'p', label: null },
          details: {},
        }),
      );
      await asTenant(async () => {
        await expect(AuditEventModel.updateMany({}, { action: 'x' })).rejects.toThrow(
          /cannot be changed/,
        );
        await expect(AuditEventModel.deleteMany({})).rejects.toThrow(/cannot be changed/);
        await expect(AuditEventModel.deleteOne({})).rejects.toThrow(/cannot be changed/);
        await expect(AuditEventModel.findOneAndUpdate({}, { action: 'x' })).rejects.toThrow(
          /cannot be changed/,
        );
        expect(await store.list({ limit: 10 })).toMatchObject({
          events: [{ action: 'project.created' }],
        });
      });
    });

    it('expires events after the retention period (index exists)', async () => {
      const indexes = await AuditEventModel.collection.indexes();
      const ttl = indexes.find((i) => i.key.createdAt === 1);
      expect(ttl?.expireAfterSeconds).toBe(365 * 24 * 60 * 60);
    });
  });
});
