import { describeWorkspaceStoreContract } from './workspace-store-contract.js';
import { createMemoryWorkspaceStore } from './memory-workspace-store.js';

describeWorkspaceStoreContract('Memory workspace store', () =>
  Promise.resolve({
    store: createMemoryWorkspaceStore(),
    userA: 'user-a',
    userB: 'user-b',
    unknownId: 'no-such-id',
  }),
);
