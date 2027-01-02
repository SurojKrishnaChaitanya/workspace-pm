import { assignableRoles, can, canManageMember } from '@app/shared';
import type { Member, Role, Workspace, WorkspaceMembership } from '@app/shared';
import type { AuditService } from '../audit/service.js';
import type { AuthService } from '../auth/auth.service.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../lib/errors.js';
import { randomSlugSuffix, slugify } from '../lib/slug.js';
import type { Actor } from './actor.js';
import { SlugTakenError } from './store.js';
import type { WorkspaceRecord, WorkspaceStore } from './store.js';

export interface WorkspaceServiceDeps {
  store: WorkspaceStore;
  /** To show names and emails in the member list */
  auth: Pick<AuthService, 'getUsers'>;
  /** Records who did what. Required, so a new service cannot forget it. */
  audit: Pick<AuditService, 'record'>;
  /** Injectable so tests can predict the suffix */
  randomSuffix?: () => string;
}

export type WorkspaceService = ReturnType<typeof createWorkspaceService>;

const MAX_SLUG_ATTEMPTS = 5;

function toWorkspace(record: WorkspaceRecord): Workspace {
  return { id: record.id, name: record.name, slug: record.slug, plan: record.plan };
}

export function createWorkspaceService({
  store,
  auth,
  audit,
  randomSuffix = randomSlugSuffix,
}: WorkspaceServiceDeps) {
  const nameOf = async (userId: string) =>
    (await auth.getUsers([userId])).find((u) => u.id === userId)?.name ?? null;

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
      await audit.record(actor, {
        action: 'workspace.renamed',
        target: { type: 'workspace', id: actor.workspace.id, label: updated.name },
        details: { from: actor.workspace.name, to: updated.name },
      });
      return toWorkspace(updated);
    },

    /** Everyone in the workspace: the owner first, then the rest by name. */
    async listMembers(actor: Actor): Promise<Member[]> {
      if (!can(actor.role, 'member.view')) throw new ForbiddenError();
      const memberships = await store.listMembers(actor.workspace.id);
      const users = new Map(
        (await auth.getUsers(memberships.map((m) => m.userId))).map((u) => [u.id, u]),
      );

      const members: Member[] = [];
      for (const m of memberships) {
        const user = users.get(m.userId);
        if (!user) continue; // a membership whose user is gone: nothing to show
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
      await audit.record(actor, {
        action: 'member.role_changed',
        target: { type: 'member', id: targetUserId, label: await nameOf(targetUserId) },
        details: { from: target.role, to: newRole },
      });
    },

    /** Removes someone, or lets a member leave (when they remove themselves). */
    async removeMember(actor: Actor, targetUserId: string): Promise<void> {
      const leaving = targetUserId === actor.userId;
      if (leaving) {
        if (!can(actor.role, 'member.leave')) {
          throw new ForbiddenError('The owner cannot leave the workspace');
        }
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
      await audit.record(actor, {
        action: leaving ? 'member.left' : 'member.removed',
        target: { type: 'member', id: targetUserId, label: await nameOf(targetUserId) },
        details: { role: target.role },
      });
    },
  };
}
