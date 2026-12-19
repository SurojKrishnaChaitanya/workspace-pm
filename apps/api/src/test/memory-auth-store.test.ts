import { createMemoryAuthStore } from './memory-auth-store.js';
import { describeAuthStoreContract } from './auth-store-contract.js';

describeAuthStoreContract('Memory store', () =>
  Promise.resolve({ store: createMemoryAuthStore(), unknownId: 'no-such-id' }),
);
