import { beforeEach, describe, expect, it } from 'vitest';
import { SlugTakenError } from '../workspaces/store.js';
import type { WorkspaceStore } from '../workspaces/store.js';

export interface WorkspaceContractContext {
  store: WorkspaceStore;
  /** Two ids in the right format for this store (users are not looked up, only stored) */
  userA: string;
  userB: string;
  /** An id in the right format for this store, but that matches nothing */
  unknownId: string;
}

/**
 * The behaviour every WorkspaceStore must have. Runs against the in-memory store always,
 * and against the real MongoDB store when TEST_MONGODB_URI is set.
 */
export function describeWorkspaceStoreContract(
  name: string,
  setup: () => Promise<WorkspaceContractContext>,
) {
  describe(`${name} follows the WorkspaceStore contract`, () => {
    let ctx: WorkspaceContractContext;
    let store: WorkspaceStore;

    beforeEach(async () => {
      ctx = await setup();
      store = ctx.store;
    });

    it('creates a workspace together with its owner membership', async () => {
      const { workspace, membership } = await store.createWithOwner({
        name: 'Acme',
        slug: 'acme',
        ownerId: ctx.userA,
      });

      expect(workspace).toMatchObject({
        name: 'Acme',
        slug: 'acme',
        ownerId: ctx.userA,
        plan: 'free',
      });
      expect(workspace.createdAt).toBeInstanceOf(Date);
      expect(membership).toMatchObject({
        tenantId: workspace.id,
        userId: ctx.userA,
        role: 'owner',
      });
    });

    it('finds a workspace by slug, and returns null for an unknown one', async () => {
      const { workspace } = await store.createWithOwner({
        name: 'Acme',
        slug: 'acme',
        ownerId: ctx.userA,
      });

      expect(await store.findBySlug('acme')).toMatchObject({ id: workspace.id });
      expect(await store.findBySlug('nope')).toBeNull();
    });

    it('refuses a second workspace with the same slug and keeps the first intact', async () => {
      const first = await store.createWithOwner({ name: 'Acme', slug: 'acme', ownerId: ctx.userA });

      await expect(
        store.createWithOwner({ name: 'Other', slug: 'acme', ownerId: ctx.userB }),
      ).rejects.toBeInstanceOf(SlugTakenError);

      expect(await store.findBySlug('acme')).toMatchObject({
        id: first.workspace.id,
        name: 'Acme',
      });
      // The failed attempt must not leave a membership behind for the second user
      expect(await store.listForUser(ctx.userB)).toEqual([]);
    });

    it('finds a membership only for the right workspace and user', async () => {
      const { workspace } = await store.createWithOwner({
        name: 'Acme',
        slug: 'acme',
        ownerId: ctx.userA,
      });

      expect(await store.findMembership(workspace.id, ctx.userA)).toMatchObject({ role: 'owner' });
      expect(await store.findMembership(workspace.id, ctx.userB)).toBeNull();
      expect(await store.findMembership(ctx.unknownId, ctx.userA)).toBeNull();
    });

    it("lists only the user's own workspaces", async () => {
      await store.createWithOwner({ name: 'Acme', slug: 'acme', ownerId: ctx.userA });
      await store.createWithOwner({ name: 'Beta', slug: 'beta', ownerId: ctx.userA });
      await store.createWithOwner({ name: 'Gamma', slug: 'gamma', ownerId: ctx.userB });

      const mine = await store.listForUser(ctx.userA);
      const theirs = await store.listForUser(ctx.userB);

      expect(mine.map((entry) => entry.workspace.slug).sort()).toEqual(['acme', 'beta']);
      expect(theirs.map((entry) => entry.workspace.slug)).toEqual(['gamma']);
      expect(await store.listForUser(ctx.unknownId)).toEqual([]);
    });
  });
}
