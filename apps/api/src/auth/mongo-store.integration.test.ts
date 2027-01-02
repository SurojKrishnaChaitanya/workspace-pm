import mongoose from 'mongoose';
import { afterAll, beforeAll, describe } from 'vitest';
import { describeAuthStoreContract } from '../test/auth-store-contract.js';
import { createMongoAuthStore, initAuthModels } from './mongo-store.js';
import { AuthTokenModel, IdentityModel, SessionModel, UserModel } from './models.js';

/**
 * Runs the AuthStore contract against a real MongoDB. Skipped unless TEST_MONGODB_URI is set.
 *
 * Use a SEPARATE database (e.g. .../taskhive_test), never your development one:
 * the tests empty the auth collections before every test.
 *
 *   PowerShell:  $env:TEST_MONGODB_URI = "mongodb+srv://user:pass@cluster.mongodb.net/taskhive_test"
 *                npm test
 */
const uri = process.env.TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB auth store (real database)', () => {
  beforeAll(async () => {
    console.log('1. Connecting...');
    await mongoose.connect(uri as string, { serverSelectionTimeoutMS: 10_000, family: 4 });
    console.log('2. Connected to:', mongoose.connection.name);

    const database = mongoose.connection.name;
    if (!database.toLowerCase().includes('test')) {
      await mongoose.disconnect();
      throw new Error(
        `Refusing to run: database "${database}" does not look like a test database. ` +
          'Put "test" in its name (e.g. taskhive_test) so real data is never wiped.',
      );
    }
    console.log('3. Running initAuthModels...');
    await initAuthModels();
    console.log('4. initAuthModels done');
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describeAuthStoreContract('MongoDB store', async () => {
    await Promise.all([
      UserModel.deleteMany({}),
      SessionModel.deleteMany({}),
      AuthTokenModel.deleteMany({}),
      IdentityModel.deleteMany({}),
    ]);
    return { store: createMongoAuthStore(), unknownId: '64b7f0c2a1b2c3d4e5f60718' };
  });
});
