import mongoose from 'mongoose';
import { afterAll, beforeAll, describe } from 'vitest';
import { describeLabelStoreContract } from '../test/label-store-contract.js';
import { runAsSystem } from '../tenancy/system.js';
import { createMongoLabelStore, initLabelModels } from './mongo-store.js';
import { LabelModel } from './models.js';

/**
 * Runs the LabelStore contract against a real MongoDB, with the real tenant plugin.
 * Skipped unless TEST_MONGODB_URI is set. Use a SEPARATE database whose name contains "test"
 * (e.g. taskhive_test): the tests empty the labels collection before every test.
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB label store (real database)', () => {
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

    await initLabelModels();
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describeLabelStoreContract('MongoDB label store', async () => {
    // The only place that needs to see every workspace: emptying the test collection.
    // The query is awaited INSIDE the callback so it runs while the system scope is active.
    await runAsSystem('empty the test collection between tests', async () => {
      await LabelModel.deleteMany({});
    });
    return {
      store: createMongoLabelStore(),
      tenantA: new mongoose.Types.ObjectId().toString(),
      tenantB: new mongoose.Types.ObjectId().toString(),
      user: new mongoose.Types.ObjectId().toString(),
      unknownId: '64b7f0c2a1b2c3d4e5f60718',
    };
  });
});
