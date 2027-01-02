import type { ApiErrorBody, BillingInfo, BillingUrlResponse } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeBillingProvider } from '../test/fake-billing-provider.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

describe('billing endpoints', () => {
  let w: WorkspaceFixture;
  let fake: ReturnType<typeof createFakeBillingProvider>;

  beforeEach(async () => {
    fake = createFakeBillingProvider();
    w = await setupWorkspace({ startPlan: 'free', billingProvider: fake.provider });
  });
  afterEach(async () => {
    await w.close();
  });

  const info = async (client = w.owner) =>
    (await (await client.get('/api/w/acme/billing')).json()) as BillingInfo;
  const code = async (res: Response) => ((await res.json()) as ApiErrorBody).error.code;

  describe('GET /billing', () => {
    it('shows the Free plan, its limits and what is used', async () => {
      await w.owner.post('/api/w/acme/projects', { name: 'Web', key: 'WEB' });
      const body = await info();
      expect(body).toEqual({
        plan: 'free',
        billingEnabled: true,
        manage: 'portal',
        subscription: null,
        limits: { projects: 3, members: 5, tasksPerProject: 100 },
        // owner + admin + member + viewer
        usage: { projects: 1, members: 4 },
      });
    });

    it('counts open invitations as taken seats, and archived projects as projects', async () => {
      await w.owner.post('/api/w/acme/invitations', { email: 'new@example.com', role: 'member' });
      const made = (await (
        await w.owner.post('/api/w/acme/projects', { name: 'Old', key: 'OLD' })
      ).json()) as {
        project: { id: string };
      };
      await w.owner.post(`/api/w/acme/projects/${made.project.id}/archive`);
      expect((await info()).usage).toEqual({ projects: 1, members: 5 });
    });

    it('is open to owners and admins, closed to members and viewers', async () => {
      expect((await w.owner.get('/api/w/acme/billing')).status).toBe(200);
      expect((await w.people.admin.get('/api/w/acme/billing')).status).toBe(200);
      expect((await w.people.member.get('/api/w/acme/billing')).status).toBe(403);
      expect((await w.people.viewer.get('/api/w/acme/billing')).status).toBe(403);
    });

    it('needs a login, and says billing is off when the server has no payment provider', async () => {
      const anon = await fetch(`${w.server.url}/api/w/acme/billing`);
      expect(anon.status).toBe(401);

      const off = await setupWorkspace({ startPlan: 'free' });
      try {
        expect((await info(off.owner)).billingEnabled).toBe(false);
        const res = await off.owner.post('/api/w/acme/billing/checkout');
        expect(res.status).toBe(503);
        expect(await code(res)).toBe('UNAVAILABLE');
      } finally {
        await off.close();
      }
    });
  });

  describe('POST /billing/checkout', () => {
    it('gives the owner the provider page, told which workspace and where to come back to', async () => {
      const res = await w.owner.post('/api/w/acme/billing/checkout');
      expect(res.status).toBe(200);
      expect(((await res.json()) as BillingUrlResponse).url).toBe(
        `https://pay.example/checkout/${w.workspaceId}`,
      );
      expect(fake.checkouts).toEqual([
        {
          workspaceId: w.workspaceId,
          customerId: null,
          customerEmail: 'owner@example.com',
          successUrl: 'http://localhost:5173/w/acme/billing?checkout=success',
          cancelUrl: 'http://localhost:5173/w/acme/billing?checkout=cancelled',
        },
      ]);
    });

    it('is for the owner only', async () => {
      for (const client of [w.people.admin, w.people.member, w.people.viewer]) {
        expect((await client.post('/api/w/acme/billing/checkout')).status).toBe(403);
      }
      expect(fake.checkouts).toHaveLength(0);
    });

    it('refuses a workspace that is already on Pro', async () => {
      await w.auth.workspaceStore.setPlan(w.workspaceId, 'pro');
      const res = await w.owner.post('/api/w/acme/billing/checkout');
      expect(res.status).toBe(409);
      expect(fake.checkouts).toHaveLength(0);
    });

    it('reuses the customer of an earlier subscription', async () => {
      await w.auth.billingStore.recordCheckout(w.workspaceId, {
        customerId: 'cus_9',
        subscriptionId: 'sub_9',
      });
      await w.auth.billingStore.applySubscription(
        w.workspaceId,
        {
          customerId: 'cus_9',
          subscriptionId: 'sub_9',
          status: 'canceled',
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
        },
        new Date(),
      );
      await w.owner.post('/api/w/acme/billing/checkout');
      expect(fake.checkouts[0]?.customerId).toBe('cus_9');
    });

    it('turns a provider failure into a plain server error, with no details leaked', async () => {
      fake.state.failNext = true;
      const res = await w.owner.post('/api/w/acme/billing/checkout');
      expect(res.status).toBe(500);
      expect(JSON.stringify(await res.json())).not.toContain('provider down');
    });

    it('does not announce anything live (nothing changed yet)', async () => {
      const seen: unknown[] = [];
      const stop = w.auth.realtime.bus.subscribe(w.workspaceId, (c) => seen.push(c));
      await w.owner.post('/api/w/acme/billing/checkout');
      await new Promise((r) => setTimeout(r, 50));
      stop();
      expect(seen).toEqual([]);
    });
  });

  describe('POST /billing/portal', () => {
    it('needs an existing billing account', async () => {
      const res = await w.owner.post('/api/w/acme/billing/portal');
      expect(res.status).toBe(409);
      expect(fake.portals).toHaveLength(0);
    });

    it('opens the portal for the workspace customer, owner only', async () => {
      await w.auth.billingStore.recordCheckout(w.workspaceId, {
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
      });
      expect((await w.people.admin.post('/api/w/acme/billing/portal')).status).toBe(403);

      const res = await w.owner.post('/api/w/acme/billing/portal');
      expect(res.status).toBe(200);
      expect(((await res.json()) as BillingUrlResponse).url).toBe(
        'https://pay.example/portal/cus_1',
      );
      expect(fake.portals).toEqual([
        { customerId: 'cus_1', returnUrl: 'http://localhost:5173/w/acme/billing' },
      ]);
    });
  });

  describe('providers with no portal (cancel in our own page)', () => {
    let rz: WorkspaceFixture;
    let cancelFake: ReturnType<typeof createFakeBillingProvider>;
    beforeEach(async () => {
      cancelFake = createFakeBillingProvider('cancel');
      rz = await setupWorkspace({ startPlan: 'free', billingProvider: cancelFake.provider });
    });
    afterEach(async () => {
      await rz.close();
    });

    const subscribe = async () => {
      await rz.auth.billingStore.applySubscription(
        rz.workspaceId,
        {
          customerId: 'cus_1',
          subscriptionId: 'sub_1',
          status: 'active',
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
        },
        new Date('2026-01-01T00:00:00Z'),
      );
      await rz.auth.workspaceStore.setPlan(rz.workspaceId, 'pro');
    };

    it('reports that cancelling is done here, and has no portal', async () => {
      expect(
        ((await (await rz.owner.get('/api/w/acme/billing')).json()) as BillingInfo).manage,
      ).toBe('cancel');
      await subscribe();
      expect((await rz.owner.post('/api/w/acme/billing/portal')).status).toBe(409);
    });

    it('cancels at the end of the period: still Pro, marked as ending, and announced live', async () => {
      await subscribe();
      const seen: unknown[] = [];
      const stop = rz.auth.realtime.bus.subscribe(rz.workspaceId, (c) => seen.push(c));
      const res = await rz.owner.post('/api/w/acme/billing/cancel');
      stop();
      expect(res.status).toBe(204);
      expect(cancelFake.cancels).toEqual(['sub_1']);
      const info = (await (await rz.owner.get('/api/w/acme/billing')).json()) as BillingInfo;
      expect(info.plan).toBe('pro');
      expect(info.subscription).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
      expect(seen).toEqual([{ resource: 'workspace' }]);
    });

    it('is for the owner only, and needs a subscription to cancel', async () => {
      expect((await rz.owner.post('/api/w/acme/billing/cancel')).status).toBe(409);
      await subscribe();
      for (const client of [rz.people.admin, rz.people.member, rz.people.viewer]) {
        expect((await client.post('/api/w/acme/billing/cancel')).status).toBe(403);
      }
      expect(cancelFake.cancels).toHaveLength(0);
    });

    it('a Stripe-style provider (portal) has no cancel button endpoint to use', async () => {
      await w.auth.billingStore.recordCheckout(w.workspaceId, {
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
      });
      await w.auth.workspaceStore.setPlan(w.workspaceId, 'pro');
      expect((await w.owner.post('/api/w/acme/billing/cancel')).status).toBe(409);
    });
  });

  it("never shows another workspace's billing", async () => {
    const stranger = await w.userWith('stranger@example.com');
    await stranger.post('/api/workspaces', { name: 'Elsewhere' });
    // The stranger is not in acme: acme's billing does not exist for them
    expect((await stranger.get('/api/w/acme/billing')).status).toBe(404);
    expect((await stranger.post('/api/w/acme/billing/checkout')).status).toBe(404);
  });

  it('limits how often payment pages can be requested', async () => {
    const limited = await setupWorkspace({
      startPlan: 'free',
      billingProvider: fake.provider,
      rateLimits: { billingSessions: { windowMs: 60_000, limit: 2 } },
    });
    try {
      expect((await limited.owner.post('/api/w/acme/billing/checkout')).status).toBe(200);
      expect((await limited.owner.post('/api/w/acme/billing/checkout')).status).toBe(200);
      expect((await limited.owner.post('/api/w/acme/billing/checkout')).status).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
