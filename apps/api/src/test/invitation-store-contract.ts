import { beforeEach, describe, expect, it } from 'vitest';
import { AlreadyMemberError, InvitationUnavailableError } from '../workspaces/invitation-store.js';
import type { InvitationStore } from '../workspaces/invitation-store.js';
import type { WorkspaceStore } from '../workspaces/store.js';

export interface InvitationContractContext {
  invitations: InvitationStore;
  /** Must share membership data with `invitations` (accepting adds a membership here) */
  workspaces: WorkspaceStore;
  /** User ids in the right format for this store */
  owner: string;
  invitee: string;
  other: string;
  unknownId: string;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The behaviour every InvitationStore must have; runs on memory always, on MongoDB if configured. */
export function describeInvitationStoreContract(
  name: string,
  setup: () => Promise<InvitationContractContext>,
) {
  describe(`${name} follows the InvitationStore contract`, () => {
    let ctx: InvitationContractContext;
    let tenantA: string;
    let tenantB: string;
    const now = new Date('2026-01-01T00:00:00Z');
    const later = (ms: number) => new Date(now.getTime() + ms);
    let counter = 0;

    beforeEach(async () => {
      ctx = await setup();
      tenantA = (await ctx.workspaces.createWithOwner({ name: 'A', slug: 'a', ownerId: ctx.owner }))
        .workspace.id;
      tenantB = (await ctx.workspaces.createWithOwner({ name: 'B', slug: 'b', ownerId: ctx.other }))
        .workspace.id;
    });

    const invite = (
      overrides: Partial<{
        tenantId: string;
        email: string;
        role: 'admin' | 'member' | 'viewer';
        expiresAt: Date;
      }> = {},
    ) =>
      ctx.invitations.create({
        tenantId: tenantA,
        email: 'new@example.com',
        role: 'member',
        tokenHash: `hash-${++counter}-${Math.random()}`,
        invitedBy: ctx.owner,
        expiresAt: later(7 * DAY),
        ...overrides,
      });

    it('creates an invitation that is pending, and finds it by id and by token hash', async () => {
      const created = await invite();

      expect(created).toMatchObject({
        tenantId: tenantA,
        email: 'new@example.com',
        role: 'member',
        invitedBy: ctx.owner,
        acceptedAt: null,
        revokedAt: null,
      });
      expect(await ctx.invitations.findById(tenantA, created.id)).toMatchObject({ id: created.id });
      expect(await ctx.invitations.findByTokenHash(created.tokenHash)).toMatchObject({
        id: created.id,
      });
      expect(await ctx.invitations.findByTokenHash('unknown')).toBeNull();
    });

    it("cannot see another workspace's invitation by id", async () => {
      const created = await invite();

      expect(await ctx.invitations.findById(tenantB, created.id)).toBeNull();
      expect(await ctx.invitations.findById(tenantA, ctx.unknownId)).toBeNull();
      expect(await ctx.invitations.findById(tenantA, 'not-an-id')).toBeNull();
    });

    it('lists only pending invitations of the workspace, oldest first', async () => {
      const first = await invite({ email: 'one@example.com' });
      const second = await invite({ email: 'two@example.com' });
      await invite({ email: 'three@example.com', expiresAt: later(-MINUTE) }); // expired
      const revoked = await invite({ email: 'four@example.com' });
      await ctx.invitations.revoke(tenantA, revoked.id, now);
      await invite({ tenantId: tenantB, email: 'other@example.com' });

      const pending = await ctx.invitations.listPending(tenantA, now);

      expect(pending.map((i) => i.id)).toEqual([first.id, second.id]);
    });

    it('revokes a pending invitation once, and only inside its own workspace', async () => {
      const created = await invite();

      expect(await ctx.invitations.revoke(tenantB, created.id, now)).toBe(false);
      expect(await ctx.invitations.revoke(tenantA, created.id, now)).toBe(true);
      expect(await ctx.invitations.revoke(tenantA, created.id, now)).toBe(false);
      expect(await ctx.invitations.revoke(tenantA, 'not-an-id', now)).toBe(false);
      expect((await ctx.invitations.findById(tenantA, created.id))?.revokedAt).toBeInstanceOf(Date);
    });

    it('revokes every pending invitation for an email in one workspace only', async () => {
      const a1 = await invite();
      const a2 = await invite();
      const otherEmail = await invite({ email: 'else@example.com' });
      const otherTenant = await invite({ tenantId: tenantB });

      await ctx.invitations.revokePendingForEmail(tenantA, 'new@example.com', now);

      expect((await ctx.invitations.findById(tenantA, a1.id))?.revokedAt).not.toBeNull();
      expect((await ctx.invitations.findById(tenantA, a2.id))?.revokedAt).not.toBeNull();
      expect((await ctx.invitations.findById(tenantA, otherEmail.id))?.revokedAt).toBeNull();
      expect((await ctx.invitations.findById(tenantB, otherTenant.id))?.revokedAt).toBeNull();
    });

    describe('accept', () => {
      it('uses the invitation and adds the membership with the invited role', async () => {
        const created = await invite({ role: 'viewer' });

        const membership = await ctx.invitations.accept(created.id, ctx.invitee, now);

        expect(membership).toMatchObject({
          tenantId: tenantA,
          userId: ctx.invitee,
          role: 'viewer',
        });
        expect(await ctx.workspaces.findMembership(tenantA, ctx.invitee)).toMatchObject({
          role: 'viewer',
        });
        expect((await ctx.invitations.findById(tenantA, created.id))?.acceptedAt).toBeInstanceOf(
          Date,
        );
        expect(await ctx.invitations.listPending(tenantA, now)).toEqual([]);
      });

      it('works only once', async () => {
        const created = await invite();
        await ctx.invitations.accept(created.id, ctx.invitee, now);

        await expect(ctx.invitations.accept(created.id, ctx.other, now)).rejects.toBeInstanceOf(
          InvitationUnavailableError,
        );
        expect(await ctx.workspaces.findMembership(tenantA, ctx.other)).toBeNull();
      });

      it('refuses revoked, expired and unknown invitations', async () => {
        const revoked = await invite();
        await ctx.invitations.revoke(tenantA, revoked.id, now);
        const expired = await invite({ expiresAt: later(-MINUTE) });

        for (const id of [revoked.id, expired.id, ctx.unknownId, 'not-an-id']) {
          await expect(ctx.invitations.accept(id, ctx.invitee, now)).rejects.toBeInstanceOf(
            InvitationUnavailableError,
          );
        }
        expect(await ctx.workspaces.findMembership(tenantA, ctx.invitee)).toBeNull();
      });

      it('refuses someone who is already a member, and does not use up the invitation', async () => {
        const created = await invite();

        await expect(ctx.invitations.accept(created.id, ctx.owner, now)).rejects.toBeInstanceOf(
          AlreadyMemberError,
        );

        expect((await ctx.invitations.findById(tenantA, created.id))?.acceptedAt).toBeNull();
        expect(await ctx.invitations.listPending(tenantA, now)).toHaveLength(1);
      });

      it('lets two people race for one invitation: exactly one wins', async () => {
        const created = await invite();

        const results = await Promise.allSettled([
          ctx.invitations.accept(created.id, ctx.invitee, now),
          ctx.invitations.accept(created.id, ctx.other, now),
        ]);

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      });
    });
  });
}
