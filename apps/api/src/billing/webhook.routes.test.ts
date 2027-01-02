import type { BillingInfo, RealtimeChange } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_SIGNATURE, createFakeBillingProvider } from '../test/fake-billing-provider.js';
import type { WireEvent } from '../test/fake-billing-provider.js';
import { createTestAuth } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

describe('POST /api/webhooks/stripe', () => {
  let w: WorkspaceFixture;
  let n = 0;
  const t = (minutes: number) => Date.UTC(2026, 0, 1, 0, minutes);

  beforeEach(async () => {
    w = await setupWorkspace({
      startPlan: 'free',
      billingProvider: createFakeBillingProvider().provider,
    });
  });
  afterEach(async () => {
    await w.close();
  });

  const send = (
    event: object,
    signature: string | null = FAKE_SIGNATURE,
    type = 'application/json',
  ) =>
    fetch(`${w.server.url}/api/webhooks/stripe`, {
      method: 'POST',
      headers: { 'Content-Type': type, ...(signature ? { 'Stripe-Signature': signature } : {}) },
      body: JSON.stringify(event),
    });

  const checkout = (over: Record<string, unknown> = {}): WireEvent =>
    ({
      id: `evt_${++n}`,
      createdAt: t(1),
      type: 'checkout_completed',
      workspaceId: w.workspaceId,
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      ...over,
    }) as WireEvent;

  const change = (over: Record<string, unknown> = {}): WireEvent =>
    ({
      id: `evt_${++n}`,
      createdAt: t(2),
      type: 'subscription_changed',
      workspaceId: w.workspaceId,
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      status: 'active',
      currentPeriodEnd: t(5000),
      cancelAtPeriodEnd: false,
      ...over,
    }) as WireEvent;

  const plan = async () =>
    ((await (await w.owner.get('/api/w/acme/billing')).json()) as BillingInfo).plan;
  const billing = async () =>
    (await (await w.owner.get('/api/w/acme/billing')).json()) as BillingInfo;

  it('upgrades the workspace to Pro when checkout completes', async () => {
    expect(await plan()).toBe('free');
    const res = await send(checkout());
    expect(res.status).toBe(200);
    expect(await plan()).toBe('pro');
    expect((await billing()).subscription).toMatchObject({ status: 'active' });
  });

  it('works with no login and outside the per-IP API limiter', async () => {
    const auth = createTestAuth({
      billingProvider: createFakeBillingProvider().provider,
      rateLimits: { api: { windowMs: 60_000, limit: 1 } },
    });
    const server = await startTestServer(auth.app);
    try {
      for (let i = 0; i < 3; i++) {
        const res = await fetch(`${server.url}/api/webhooks/stripe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Stripe-Signature': FAKE_SIGNATURE },
          body: JSON.stringify({ id: `evt_l${i}`, createdAt: 1, type: 'ignored' }),
        });
        expect(res.status).toBe(200);
      }
    } finally {
      await server.close();
    }
  });

  it('refuses a forged, unsigned or non-JSON webhook and changes nothing', async () => {
    expect((await send(checkout(), 'forged')).status).toBe(400);
    expect((await send(checkout(), null)).status).toBe(400);
    expect((await send(checkout(), FAKE_SIGNATURE, 'text/plain')).status).toBe(400);
    expect(await plan()).toBe('free');
  });

  it('does nothing the second time the same event arrives', async () => {
    const event = checkout();
    expect(await (await send(event)).json()).toMatchObject({ result: 'processed' });
    await send(change({ status: 'canceled', createdAt: t(9) }));
    expect(await plan()).toBe('free');
    // Replaying the checkout must not bring Pro back
    expect(await (await send(event)).json()).toMatchObject({ result: 'duplicate' });
    expect(await plan()).toBe('free');
  });

  it('follows the subscription: past due keeps Pro, cancelled drops to Free', async () => {
    await send(checkout());
    await send(change({ status: 'past_due', createdAt: t(3) }));
    expect(await plan()).toBe('pro');
    await send(change({ status: 'canceled', createdAt: t(4) }));
    expect(await plan()).toBe('free');
  });

  it('shows a pending cancellation and the paid-until date, still on Pro', async () => {
    await send(checkout());
    await send(change({ cancelAtPeriodEnd: true }));
    const body = await billing();
    expect(body.plan).toBe('pro');
    expect(body.subscription).toEqual({
      status: 'active',
      currentPeriodEnd: new Date(t(5000)).toISOString(),
      cancelAtPeriodEnd: true,
    });
  });

  it('ignores an old event that arrives late', async () => {
    await send(change({ status: 'canceled', createdAt: t(10) }));
    await send(change({ status: 'active', createdAt: t(3) }));
    expect(await plan()).toBe('free');
  });

  it('copes with subscription news arriving before the checkout event', async () => {
    await send(change({ createdAt: t(1) }));
    expect(await plan()).toBe('pro');
    await send(checkout({ createdAt: t(2) }));
    expect(await plan()).toBe('pro');
  });

  it('a late checkout event does not undo a cancellation that already arrived', async () => {
    await send(change({ status: 'canceled', createdAt: t(8) }));
    await send(checkout({ createdAt: t(2) }));
    expect(await plan()).toBe('free');
  });

  it('subscribes again after cancelling', async () => {
    await send(checkout());
    await send(change({ status: 'canceled', createdAt: t(3) }));
    expect(await plan()).toBe('free');
    await send(checkout({ subscriptionId: 'sub_2', createdAt: t(20) }));
    expect(await plan()).toBe('pro');
    // Late news about the old subscription changes nothing
    await send(change({ status: 'canceled', createdAt: t(25) }));
    expect(await plan()).toBe('pro');
  });

  it('finds the workspace by customer when an event carries no workspace', async () => {
    await send(checkout());
    await send(change({ workspaceId: null, status: 'canceled', createdAt: t(3) }));
    expect(await plan()).toBe('free');
  });

  it('answers 200 and changes nothing for a workspace it does not know, or an event it does not use', async () => {
    const unknown = await send(checkout({ workspaceId: 'nope' }));
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toMatchObject({ result: 'ignored' });
    const orphan = await send(change({ workspaceId: null, customerId: 'cus_unknown' }));
    expect(await orphan.json()).toMatchObject({ result: 'ignored' });
    expect(await (await send({ id: 'evt_i', createdAt: 1, type: 'ignored' })).json()).toMatchObject(
      {
        result: 'ignored',
      },
    );
    expect(await plan()).toBe('free');
  });

  it('tells everyone watching the workspace when the plan changes, but not for a repeat', async () => {
    const seen: RealtimeChange[] = [];
    const stop = w.auth.realtime.bus.subscribe(w.workspaceId, (c) => seen.push(c));
    const event = checkout();
    await send(event);
    await send(event);
    stop();
    expect(seen).toEqual([{ resource: 'workspace' }]);
  });

  it('lets the provider retry when handling fails (answers 500, event not marked done)', async () => {
    const original = w.auth.workspaceStore.setPlan;
    let failures = 1;
    w.auth.workspaceStore.setPlan = async (...args) => {
      if (failures-- > 0) throw new Error('database down');
      return original(...args);
    };
    const event = checkout();
    expect((await send(event)).status).toBe(500);
    expect(await plan()).toBe('free');
    expect((await send(event)).status).toBe(200);
    expect(await plan()).toBe('pro');
  });

  it('answers 503 when billing is off, so nothing can be applied', async () => {
    const off = await setupWorkspace();
    try {
      const res = await fetch(`${off.server.url}/api/webhooks/stripe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(res.status).toBe(503);
    } finally {
      await off.close();
    }
  });
});
