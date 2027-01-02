import mongoose from 'mongoose';
import { describeBillingStoreContract } from './billing-store-contract.js';
import { createMemoryBillingStore } from './memory-billing-store.js';

describeBillingStoreContract('Memory billing store', () =>
  Promise.resolve({
    store: createMemoryBillingStore(),
    newId: () => new mongoose.Types.ObjectId().toString(),
  }),
);
