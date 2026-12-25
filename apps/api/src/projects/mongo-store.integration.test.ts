import mongoose from 'mongoose';
import { afterAll, beforeAll, describe } from 'vitest';
import { describeProjectStoreContract } from '../test/project-store-contract.js';
import { runAsSystem } from '../tenancy/system.js';
import { createMongoProjectStore, initProjectModels } from './mongo-store.js';
import { ProjectModel } from './models.js';

/**
 * Runs the ProjectStore contract against a real MongoDB, with the real tenant plugin.
 * Skipped unless TEST_MONGODB_URI is set. Use a SEPARATE database whose name contains "test"
 * (e.g. taskhive_test): the tests empty the projects collection before every test.
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB project store (real database)', () => {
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

    await initProjectModels();
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describeProjectStoreContract('MongoDB project store', async () => {
    // The only place that needs to see every workspace: emptying the test collection
    await runAsSystem('empty the test collection between tests', async () => {
      await ProjectModel.deleteMany({});
    });
    return {
      store: createMongoProjectStore(),
      tenantA: new mongoose.Types.ObjectId().toString(),
      tenantB: new mongoose.Types.ObjectId().toString(),
      user: new mongoose.Types.ObjectId().toString(),
      unknownId: '64b7f0c2a1b2c3d4e5f60718',
      expireRemovalMarks: () =>
        runAsSystem('age the removal marks', async () => {
          await ProjectModel.updateMany(
            { removingColumnId: { $ne: null } },
            { $set: { removingSince: new Date(0) } },
          );
        }),
    };
  });
});
