import { describeLabelStoreContract } from './label-store-contract.js';
import { createMemoryLabelStore } from './memory-label-store.js';

describeLabelStoreContract('Memory label store', () =>
  Promise.resolve({
    store: createMemoryLabelStore(),
    tenantA: 'tenant-a',
    tenantB: 'tenant-b',
    user: 'user-1',
    unknownId: 'no-such-id',
  }),
);
