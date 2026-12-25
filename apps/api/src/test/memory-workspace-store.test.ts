import { randomUUID } from 'node:crypto';
import type { MembershipRecord } from '../workspaces/store.js';
import { describeWorkspaceStoreContract } from './workspace-store-contract.js';
import { createMemoryWorkspaceStore } from './memory-workspace-store.js';

describeWorkspaceStoreContract('Memory workspace store', () => {
  const memberships = new Map<string, MembershipRecord>();
  return Promise.resolve({
    store: createMemoryWorkspaceStore(memberships),
    userA: 'user-a',
    userB: 'user-b',
    unknownId: 'no-such-id',
    addMember(tenantId: string, userId: string, role: 'admin' | 'member' | 'viewer') {
      const id = randomUUID();
      memberships.set(id, { id, tenantId, userId, role, joinedAt: new Date() });
      return Promise.resolve();
    },
  });
});
