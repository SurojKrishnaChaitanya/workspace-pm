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
  /** Puts a user in a workspace with a role (the invitation flow does this in the real app) */
  addMember(tenantId: string, userId: string, role: 'admin' | 'member' | 'viewer'): Promise<void>;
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
      // Text that is not an id (it can come straight from a URL) is simply "not a member"
      expect(await store.findMembership(workspace.id, 'not-an-id')).toBeNull();
      expect(await store.findMembership('not-an-id', ctx.userA)).toBeNull();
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

    describe('team management', () => {
      async function team() {
        const { workspace } = await store.createWithOwner({
          name: 'Acme',
          slug: 'acme',
          ownerId: ctx.userA,
        });
        await ctx.addMember(workspace.id, ctx.userB, 'member');
        return workspace;
      }

      it('lists the members of one workspace, oldest first', async () => {
        const acme = await team();
        const other = await store.createWithOwner({
          name: 'Beta',
          slug: 'beta',
          ownerId: ctx.userB,
        });

        const members = await store.listMembers(acme.id);
        expect(members.map((m) => [m.userId, m.role])).toEqual([
          [ctx.userA, 'owner'],
          [ctx.userB, 'member'],
        ]);
        expect((await store.listMembers(other.workspace.id)).map((m) => m.userId)).toEqual([
          ctx.userB,
        ]);
        expect(await store.listMembers(ctx.unknownId)).toEqual([]);
      });

      it('changes a role only while the person still has the role the caller saw', async () => {
        const acme = await team();
        const base = { tenantId: acme.id, userId: ctx.userB };

        expect(await store.updateMemberRole({ ...base, from: 'member', to: 'admin' })).toBe(true);
        expect((await store.findMembership(acme.id, ctx.userB))?.role).toBe('admin');

        // A second caller who still thinks they are a member changes nothing
        expect(await store.updateMemberRole({ ...base, from: 'member', to: 'viewer' })).toBe(false);
        expect((await store.findMembership(acme.id, ctx.userB))?.role).toBe('admin');
      });

      it('never changes an owner, and never makes one', async () => {
        const acme = await team();
        const demote = store.updateMemberRole({
          tenantId: acme.id,
          userId: ctx.userA,
          from: 'owner' as never,
          to: 'member',
        });
        const promote = store.updateMemberRole({
          tenantId: acme.id,
          userId: ctx.userB,
          from: 'member',
          to: 'owner' as never,
        });

        expect(await demote).toBe(false);
        expect(await promote).toBe(false);
        expect((await store.findMembership(acme.id, ctx.userA))?.role).toBe('owner');
        expect((await store.findMembership(acme.id, ctx.userB))?.role).toBe('member');
      });

      it('does not touch a member of a different workspace', async () => {
        const acme = await team();
        const beta = await store.createWithOwner({
          name: 'Beta',
          slug: 'beta',
          ownerId: ctx.userA,
        });

        expect(
          await store.updateMemberRole({
            tenantId: beta.workspace.id,
            userId: ctx.userB,
            from: 'member',
            to: 'viewer',
          }),
        ).toBe(false);
        expect(
          await store.removeMember({
            tenantId: beta.workspace.id,
            userId: ctx.userB,
            expectedRole: 'member',
          }),
        ).toBe(false);
        expect((await store.findMembership(acme.id, ctx.userB))?.role).toBe('member');
      });

      it('removes a member only while the role still matches, and never an owner', async () => {
        const acme = await team();

        expect(
          await store.removeMember({
            tenantId: acme.id,
            userId: ctx.userB,
            expectedRole: 'viewer',
          }),
        ).toBe(false);
        expect(await store.findMembership(acme.id, ctx.userB)).not.toBeNull();

        expect(
          await store.removeMember({
            tenantId: acme.id,
            userId: ctx.userB,
            expectedRole: 'member',
          }),
        ).toBe(true);
        expect(await store.findMembership(acme.id, ctx.userB)).toBeNull();
        expect(await store.listForUser(ctx.userB)).toEqual([]);
        const removal = store.removeMember({
          tenantId: acme.id,
          userId: ctx.userA,
          expectedRole: 'owner' as never,
        });
        expect(await removal).toBe(false);
        expect(await store.findMembership(acme.id, ctx.userA)).not.toBeNull();
      });

      it('renames a workspace and keeps its address', async () => {
        const acme = await team();

        const renamed = await store.rename(acme.id, 'Acme Corp');
        expect(renamed).toMatchObject({ id: acme.id, name: 'Acme Corp', slug: 'acme' });
        expect((await store.findBySlug('acme'))?.name).toBe('Acme Corp');
        expect(await store.rename(ctx.unknownId, 'Nope')).toBeNull();
      });

      it('finds a workspace by id, and changes its plan without touching anything else', async () => {
        const acme = await team();
        expect(await store.findById(acme.id)).toMatchObject({
          id: acme.id,
          slug: 'acme',
          plan: 'free',
        });
        expect(await store.findById(ctx.unknownId)).toBeNull();
        expect(await store.findById('not-an-id')).toBeNull();

        expect(await store.setPlan(acme.id, 'pro')).toMatchObject({
          id: acme.id,
          plan: 'pro',
          name: acme.name,
        });
        expect((await store.findBySlug('acme'))?.plan).toBe('pro');
        expect((await store.listMembers(acme.id)).length).toBeGreaterThan(0);
        expect((await store.setPlan(acme.id, 'free'))?.plan).toBe('free');
        expect(await store.setPlan(ctx.unknownId, 'pro')).toBeNull();
      });
    });
  });
}
