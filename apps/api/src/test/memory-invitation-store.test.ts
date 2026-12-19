import type { MembershipRecord } from '../workspaces/store.js';
import { describeInvitationStoreContract } from './invitation-store-contract.js';
import { createMemoryInvitationStore } from './memory-invitation-store.js';
import { createMemoryWorkspaceStore } from './memory-workspace-store.js';

describeInvitationStoreContract('Memory invitation store', () => {
  const memberships = new Map<string, MembershipRecord>();
  return Promise.resolve({
    invitations: createMemoryInvitationStore(memberships),
    workspaces: createMemoryWorkspaceStore(memberships),
    owner: 'owner',
    invitee: 'invitee',
    other: 'other',
    unknownId: 'no-such-id',
  });
});
