import mongoose from 'mongoose';
import { afterAll, beforeAll, describe } from 'vitest';
import { createClock, describeJobQueueContract } from '../test/job-queue-contract.js';
import { createMongoJobQueue, initJobModels } from './mongo-queue.js';
import { JobModel } from './models.js';

/**
 * Runs the JobQueue contract against a real MongoDB. Skipped unless TEST_MONGODB_URI is set.
 * Use a SEPARATE database whose name contains "test" (e.g. taskhive_test): every test
 * empties the jobs collection.
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB job queue (real database)', () => {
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

    await initJobModels();
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describeJobQueueContract('MongoDB job queue', async () => {
    await JobModel.deleteMany({});
    const clock = createClock();
    return { queue: createMongoJobQueue({ now: clock.now }), clock };
  });
});
