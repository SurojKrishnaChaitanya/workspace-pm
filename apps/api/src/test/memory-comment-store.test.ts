import { randomUUID } from 'node:crypto';
import { describeCommentStoreContract } from './comment-store-contract.js';
import { createMemoryCommentStore } from './memory-comment-store.js';

describeCommentStoreContract('Memory comment store', () =>
  Promise.resolve({
    store: createMemoryCommentStore(),
    tenantA: 'tenant-a',
    tenantB: 'tenant-b',
    user: 'user-1',
    newId: () => randomUUID(),
  }),
);
