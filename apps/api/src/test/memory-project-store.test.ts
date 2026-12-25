import { describeProjectStoreContract } from './project-store-contract.js';
import { createMemoryProjectStore } from './memory-project-store.js';

describeProjectStoreContract('Memory project store', () => {
  const store = createMemoryProjectStore();
  return Promise.resolve({
    store,
    tenantA: 'tenant-a',
    tenantB: 'tenant-b',
    user: 'user-1',
    unknownId: 'no-such-id',
    expireRemovalMarks: () => Promise.resolve(store.expireRemovalMarks()),
  });
});
