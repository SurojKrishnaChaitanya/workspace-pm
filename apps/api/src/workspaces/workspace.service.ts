import type { Role, Workspace, WorkspaceMembership } from '@app/shared';
import { ConflictError } from '../lib/errors.js';
import { randomSlugSuffix, slugify } from '../lib/slug.js';
import { SlugTakenError } from './store.js';
import type { WorkspaceRecord, WorkspaceStore } from './store.js';

export interface WorkspaceServiceDeps {
  store: WorkspaceStore;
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
  randomSuffix = randomSlugSuffix,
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
  };
}
