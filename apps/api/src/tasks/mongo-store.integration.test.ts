import mongoose from 'mongoose';
import { afterAll, beforeAll, describe } from 'vitest';
import { describeTaskStoreContract } from '../test/task-store-contract.js';
import { runAsSystem } from '../tenancy/system.js';
import { createMongoTaskStore, initTaskModels } from './mongo-store.js';
import { TaskModel } from './models.js';

/**
 * Runs the TaskStore contract against a real MongoDB, with the real tenant plugin.
 * Skipped unless TEST_MONGODB_URI is set. Use a SEPARATE database whose name contains "test"
 * (e.g. taskhive_test): the tests empty the tasks collection before every test.
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB task store (real database)', () => {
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

    await initTaskModels();
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describeTaskStoreContract('MongoDB task store', async () => {
    // The only place that needs to see every workspace: emptying the test collection.
    // The query is awaited INSIDE the callback so it runs while the system scope is active.
    await runAsSystem('empty the test collection between tests', async () => {
      await TaskModel.deleteMany({});
    });
    return {
      store: createMongoTaskStore(),
      tenantA: new mongoose.Types.ObjectId().toString(),
      tenantB: new mongoose.Types.ObjectId().toString(),
      user: new mongoose.Types.ObjectId().toString(),
      newId: () => new mongoose.Types.ObjectId().toString(),
    };
  });
});
