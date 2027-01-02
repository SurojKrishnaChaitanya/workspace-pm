import mongoose from 'mongoose';
import { afterAll, beforeAll, describe } from 'vitest';
import { describeBillingStoreContract } from '../test/billing-store-contract.js';
import { BillingEventModel, BillingModel } from './models.js';
import { createMongoBillingStore, initBillingModels } from './mongo-store.js';

/**
 * Runs the BillingStore contract against a real MongoDB. Skipped unless TEST_MONGODB_URI is set.
 * Use a SEPARATE database whose name contains "test" (e.g. taskhive_test): every test empties
 * the billing collections.
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB billing store (real database)', () => {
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

    await initBillingModels();
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describeBillingStoreContract('MongoDB billing store', async () => {
    await Promise.all([BillingModel.deleteMany({}), BillingEventModel.deleteMany({})]);
    return {
      store: createMongoBillingStore(),
      newId: () => new mongoose.Types.ObjectId().toString(),
    };
  });
});
