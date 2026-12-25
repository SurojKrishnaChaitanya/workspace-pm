import mongoose from 'mongoose';
import { afterAll, beforeAll, describe } from 'vitest';
import { describeWorkspaceStoreContract } from '../test/workspace-store-contract.js';
import { createMongoWorkspaceStore, initWorkspaceModels } from './mongo-store.js';
import { MembershipModel, TenantModel } from './models.js';

/**
 * Runs the WorkspaceStore contract against a real MongoDB. Skipped unless TEST_MONGODB_URI is set.
 * Use a SEPARATE database whose name contains "test" (e.g. taskhive_test): the tests empty the
 * workspace collections before every test. See the auth integration test for the PowerShell steps.
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB workspace store (real database)', () => {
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

    await initWorkspaceModels();
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describeWorkspaceStoreContract('MongoDB workspace store', async () => {
    await Promise.all([TenantModel.deleteMany({}), MembershipModel.deleteMany({})]);
    return {
      store: createMongoWorkspaceStore(),
      userA: new mongoose.Types.ObjectId().toString(),
      userB: new mongoose.Types.ObjectId().toString(),
      unknownId: '64b7f0c2a1b2c3d4e5f60718',
      async addMember(tenantId, userId, role) {
        await MembershipModel.create({ tenantId, userId, role, joinedAt: new Date() });
      },
    };
  });
});
