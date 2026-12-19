import { randomUUID } from 'node:crypto';
import { AlreadyMemberError, InvitationUnavailableError } from '../workspaces/invitation-store.js';
import type { InvitationRecord, InvitationStore } from '../workspaces/invitation-store.js';
import type { MembershipRecord } from '../workspaces/store.js';

/**
 * An InvitationStore in memory. Pass the same `memberships` map to
 * createMemoryWorkspaceStore so accepted invitations show up as memberships there.
 */
export function createMemoryInvitationStore(
  memberships: Map<string, MembershipRecord>,
): InvitationStore {
  const invitations = new Map<string, InvitationRecord>();
  const copy = <T extends object>(value: T): T => ({ ...value });

  const isPending = (inv: InvitationRecord, now: Date) =>
    inv.acceptedAt === null && inv.revokedAt === null && inv.expiresAt.getTime() > now.getTime();

  return {
    async create(input) {
      const record: InvitationRecord = {
        id: randomUUID(),
        ...input,
        createdAt: new Date(),
        acceptedAt: null,
        revokedAt: null,
      };
      invitations.set(record.id, record);
      return copy(record);
    },

    async findById(tenantId, id) {
      const found = invitations.get(id);
      return found && found.tenantId === tenantId ? copy(found) : null;
    },

    async findByTokenHash(tokenHash) {
      const found = [...invitations.values()].find((inv) => inv.tokenHash === tokenHash);
      return found ? copy(found) : null;
    },

    async listPending(tenantId, now) {
      return [...invitations.values()]
        .filter((inv) => inv.tenantId === tenantId && isPending(inv, now))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(copy);
    },

    async revoke(tenantId, id, now) {
      const found = invitations.get(id);
      if (!found || found.tenantId !== tenantId || !isPending(found, now)) return false;
      found.revokedAt = now;
      return true;
    },

    async revokePendingForEmail(tenantId, email, now) {
      for (const inv of invitations.values()) {
        if (inv.tenantId === tenantId && inv.email === email && isPending(inv, now)) {
          inv.revokedAt = now;
        }
      }
    },

    async accept(invitationId, userId, now) {
      const invitation = invitations.get(invitationId);
      if (!invitation || !isPending(invitation, now)) throw new InvitationUnavailableError();

      const alreadyMember = [...memberships.values()].some(
        (m) => m.tenantId === invitation.tenantId && m.userId === userId,
      );
      if (alreadyMember) throw new AlreadyMemberError(); // nothing was changed yet

      invitation.acceptedAt = now;
      const membership: MembershipRecord = {
        id: randomUUID(),
        tenantId: invitation.tenantId,
        userId,
        role: invitation.role,
        joinedAt: now,
      };
      memberships.set(membership.id, membership);
      return copy(membership);
    },
  };
}
