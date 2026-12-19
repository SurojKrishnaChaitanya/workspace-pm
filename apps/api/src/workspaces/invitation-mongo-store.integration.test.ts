import mongoose from 'mongoose';
import { afterAll, beforeAll, describe } from 'vitest';
import { describeInvitationStoreContract } from '../test/invitation-store-contract.js';
import { createMongoInvitationStore, initInvitationModels } from './invitation-mongo-store.js';
import { InvitationModel } from './invitation-models.js';
import { createMongoWorkspaceStore, initWorkspaceModels } from './mongo-store.js';
import { MembershipModel, TenantModel } from './models.js';

/**
 * Runs the InvitationStore contract against a real MongoDB. Skipped unless TEST_MONGODB_URI is set.
 * Use a database whose name contains "test": the collections are emptied before every test.
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB invitation store (real database)', () => {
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
    await initInvitationModels();
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describeInvitationStoreContract('MongoDB invitation store', async () => {
    await Promise.all([
      InvitationModel.deleteMany({}),
      TenantModel.deleteMany({}),
      MembershipModel.deleteMany({}),
    ]);
    const id = () => new mongoose.Types.ObjectId().toString();
    return {
      invitations: createMongoInvitationStore(),
      workspaces: createMongoWorkspaceStore(),
      owner: id(),
      invitee: id(),
      other: id(),
      unknownId: '64b7f0c2a1b2c3d4e5f60718',
    };
  });
});
