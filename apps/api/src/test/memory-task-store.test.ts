import { randomUUID } from 'node:crypto';
import { describeTaskStoreContract } from './task-store-contract.js';
import { createMemoryTaskStore } from './memory-task-store.js';

describeTaskStoreContract('Memory task store', () =>
  Promise.resolve({
    store: createMemoryTaskStore(),
    tenantA: 'tenant-a',
    tenantB: 'tenant-b',
    user: 'user-1',
    newId: () => randomUUID(),
  }),
);
