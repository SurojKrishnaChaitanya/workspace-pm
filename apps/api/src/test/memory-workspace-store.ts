import { randomUUID } from 'node:crypto';
import type { Plan } from '@app/shared';
import { SlugTakenError } from '../workspaces/store.js';
import type { MembershipRecord, WorkspaceRecord, WorkspaceStore } from '../workspaces/store.js';

/** A WorkspaceStore that lives in memory. Used by tests so they need no database. */
export function createMemoryWorkspaceStore(
  /** Shared with the memory invitation store, so accepting an invitation adds a membership here */
  memberships = new Map<string, MembershipRecord>(),
  /** The plan new workspaces start on (the real store always starts them on Free) */
  startPlan: Plan = 'free',
): WorkspaceStore {
  const workspaces = new Map<string, WorkspaceRecord>();

  const copy = <T extends object>(value: T): T => ({ ...value });

  return {
    async createWithOwner({ name, slug, ownerId }) {
      if ([...workspaces.values()].some((w) => w.slug === slug)) throw new SlugTakenError();

      const workspace: WorkspaceRecord = {
        id: randomUUID(),
        name,
        slug,
        ownerId,
        plan: startPlan,
        createdAt: new Date(),
      };
      const membership: MembershipRecord = {
        id: randomUUID(),
        tenantId: workspace.id,
        userId: ownerId,
        role: 'owner',
        joinedAt: new Date(),
      };
      workspaces.set(workspace.id, workspace);
      memberships.set(membership.id, membership);
      return { workspace: copy(workspace), membership: copy(membership) };
    },

    async findBySlug(slug) {
      const found = [...workspaces.values()].find((w) => w.slug === slug);
      return found ? copy(found) : null;
    },

    async findMembership(tenantId, userId) {
      const found = [...memberships.values()].find(
        (m) => m.tenantId === tenantId && m.userId === userId,
      );
      return found ? copy(found) : null;
    },

    async listMembers(tenantId) {
      return [...memberships.values()]
        .filter((m) => m.tenantId === tenantId)
        .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
        .map(copy);
    },

    async updateMemberRole({ tenantId, userId, from, to }) {
      if ((from as string) === 'owner' || (to as string) === 'owner') return false;
      const found = [...memberships.values()].find(
        (m) => m.tenantId === tenantId && m.userId === userId && m.role === from,
      );
      if (!found) return false;
      found.role = to;
      return true;
    },

    async removeMember({ tenantId, userId, expectedRole }) {
      if ((expectedRole as string) === 'owner') return false;
      const found = [...memberships.values()].find(
        (m) => m.tenantId === tenantId && m.userId === userId && m.role === expectedRole,
      );
      if (!found) return false;
      memberships.delete(found.id);
      return true;
    },

    async rename(tenantId, name) {
      const found = workspaces.get(tenantId);
      if (!found) return null;
      found.name = name;
      return copy(found);
    },

    async findById(tenantId) {
      const found = workspaces.get(tenantId);
      return found ? copy(found) : null;
    },

    async setPlan(tenantId, plan) {
      const found = workspaces.get(tenantId);
      if (!found) return null;
      found.plan = plan;
      return copy(found);
    },

    async listForUser(userId) {
      return [...memberships.values()]
        .filter((m) => m.userId === userId)
        .flatMap((membership) => {
          const workspace = workspaces.get(membership.tenantId);
          return workspace ? [{ workspace: copy(workspace), membership: copy(membership) }] : [];
        });
    },
  };
}
