import type { Role, Workspace, WorkspaceMembership, Member } from '@app/shared';
import { ConflictError, ForbiddenError, NotFoundError } from '../lib/errors.js';
import { randomSlugSuffix, slugify } from '../lib/slug.js';
import { SlugTakenError } from './store.js';
import type { WorkspaceRecord, WorkspaceStore } from './store.js';
import { assignableRoles, can, canManageMember } from '@app/shared';
import type { AuthService } from '../auth/auth.service.js';
import type { Actor } from './actor.js';

export interface WorkspaceServiceDeps {
  store: WorkspaceStore;
  /** Injectable so tests can predict the suffix */
  randomSuffix?: () => string;
  auth: Pick<AuthService, 'getUsers'>;
}

export type WorkspaceService = ReturnType<typeof createWorkspaceService>;

const MAX_SLUG_ATTEMPTS = 5;

function toWorkspace(record: WorkspaceRecord): Workspace {
  return { id: record.id, name: record.name, slug: record.slug, plan: record.plan };
}

export function createWorkspaceService({
  store,
  randomSuffix = randomSlugSuffix,
  auth,
}: WorkspaceServiceDeps) {
  return {
    /** Creates a workspace owned by `userId`. The address comes from the name. */
    async create(userId: string, name: string): Promise<WorkspaceMembership> {
      const base = slugify(name);

      for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
        // First try the clean address; if it is taken, add a random suffix
        const slug = attempt === 0 ? base : `${base}-${randomSuffix()}`;
        try {
          const created = await store.createWithOwner({ name, slug, ownerId: userId });
          return { workspace: toWorkspace(created.workspace), role: created.membership.role };
        } catch (err) {
          if (err instanceof SlugTakenError) continue;
          throw err;
        }
      }

      throw new ConflictError('Could not find a free address for this workspace. Try another name');
    },

    async listForUser(userId: string): Promise<WorkspaceMembership[]> {
      const entries = await store.listForUser(userId);
      return entries
        .map((entry) => ({ workspace: toWorkspace(entry.workspace), role: entry.membership.role }))
        .sort((a, b) => a.workspace.name.localeCompare(b.workspace.name));
    },

    /**
     * Which workspace is this address, and what role does this user have in it?
     * Returns null both when the workspace does not exist and when the user is not a member,
     * so the two cases look identical from outside.
     */
    async resolve(userId: string, slug: string): Promise<WorkspaceMembership | null> {
      const workspace = await store.findBySlug(slug);
      if (!workspace) return null;

      const membership = await store.findMembership(workspace.id, userId);
      if (!membership) return null;

      return { workspace: toWorkspace(workspace), role: membership.role satisfies Role };
    },

    async rename(actor: Actor, name: string): Promise<Workspace> {
      if (!can(actor.role, 'workspace.rename')) throw new ForbiddenError();
      const updated = await store.rename(actor.workspace.id, name);
      if (!updated) throw new NotFoundError('Workspace not found');
      return toWorkspace(updated);
    },

    async listMembers(actor: Actor): Promise<Member[]> {
      if (!can(actor.role, 'member.view')) throw new ForbiddenError();
      const memberships = await store.listMembers(actor.workspace.id);
      const users = new Map(
        (await auth.getUsers(memberships.map((m) => m.userId))).map((u) => [u.id, u]),
      );
      const members: Member[] = [];
      for (const m of memberships) {
        const user = users.get(m.userId);
        if (!user) continue;
        members.push({
          userId: m.userId,
          name: user.name,
          email: user.email,
          role: m.role,
          joinedAt: m.joinedAt.toISOString(),
        });
      }
      return members.sort(
        (a, b) =>
          Number(b.role === 'owner') - Number(a.role === 'owner') || a.name.localeCompare(b.name),
      );
    },

    async changeRole(
      actor: Actor,
      targetUserId: string,
      newRole: Exclude<Role, 'owner'>,
    ): Promise<void> {
      if (!can(actor.role, 'member.changeRole')) throw new ForbiddenError();
      if (targetUserId === actor.userId)
        throw new ForbiddenError('You cannot change your own role');
      const target = await store.findMembership(actor.workspace.id, targetUserId);
      if (!target) throw new NotFoundError('Member not found');
      if (!canManageMember(actor.role, target.role)) throw new ForbiddenError();
      if (!assignableRoles(actor.role).includes(newRole)) throw new ForbiddenError();
      if (target.role === newRole) return;
      const changed = await store.updateMemberRole({
        tenantId: actor.workspace.id,
        userId: targetUserId,
        from: target.role as Exclude<Role, 'owner'>,
        to: newRole,
      });
      if (!changed)
        throw new ConflictError('This member was changed by someone else. Reload and retry');
    },

    async removeMember(actor: Actor, targetUserId: string): Promise<void> {
      const leaving = targetUserId === actor.userId;
      if (leaving) {
        if (!can(actor.role, 'member.leave'))
          throw new ForbiddenError('The owner cannot leave the workspace');
      } else if (!can(actor.role, 'member.remove')) {
        throw new ForbiddenError();
      }
      const target = await store.findMembership(actor.workspace.id, targetUserId);
      if (!target) throw new NotFoundError('Member not found');
      if (target.role === 'owner') throw new ForbiddenError('The owner cannot be removed');
      if (!leaving && !canManageMember(actor.role, target.role)) throw new ForbiddenError();
      const removed = await store.removeMember({
        tenantId: actor.workspace.id,
        userId: targetUserId,
        expectedRole: target.role as Exclude<Role, 'owner'>,
      });
      if (!removed)
        throw new ConflictError('This member was changed by someone else. Reload and retry');
    },
  };
}
