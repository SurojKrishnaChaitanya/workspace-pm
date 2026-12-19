import { randomUUID } from 'node:crypto';
import { SlugTakenError } from '../workspaces/store.js';
import type { MembershipRecord, WorkspaceRecord, WorkspaceStore } from '../workspaces/store.js';

/** A WorkspaceStore that lives in memory. Used by tests so they need no database. */
export function createMemoryWorkspaceStore(
  /** Shared with the memory invitation store, so accepting an invitation adds a membership here */
  memberships = new Map<string, MembershipRecord>(),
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
        plan: 'free',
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
