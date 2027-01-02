import mongoose from 'mongoose';
import { describeAuditStoreContract } from './audit-store-contract.js';
import { createMemoryAuditStore } from './memory-audit-store.js';

const id = () => new mongoose.Types.ObjectId().toString();

describeAuditStoreContract('Memory audit store', () =>
  Promise.resolve({
    store: createMemoryAuditStore(),
    tenantA: id(),
    tenantB: id(),
    user: id(),
    otherUser: id(),
    newId: id,
  }),
);
