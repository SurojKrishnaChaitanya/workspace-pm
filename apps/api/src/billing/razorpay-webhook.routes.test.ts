import { createHmac } from 'node:crypto';
import type { BillingInfo } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';
import { createRazorpayProvider } from './razorpay-provider.js';

// The real Razorpay adapter behind the real route, with signatures made here (no network).
const SECRET = 'made-up-webhook-secret';

describe('POST /api/webhooks/razorpay', () => {
  let w: WorkspaceFixture;
  const now = Math.floor(Date.now() / 1000);

  beforeEach(async () => {
    const provider = createRazorpayProvider({
      keyId: 'rzp_test_madeup',
      keySecret: 'made-up-key-secret',
      webhookSecret: SECRET,
      planId: 'plan_madeupplan0001',
    });
    w = await setupWorkspace({ startPlan: 'free', billingProvider: provider });
  });
  afterEach(async () => {
    await w.close();
  });

  const body = (name: string, status: string, over: Record<string, unknown> = {}, at = now) =>
    JSON.stringify({
      entity: 'event',
      event: name,
      payload: {
        subscription: {
          entity: {
            id: 'sub_1',
            customer_id: 'cust_1',
            status,
            current_end: now + 86_400,
            notes: { workspaceId: w.workspaceId },
            has_scheduled_changes: false,
            ...over,
          },
        },
      },
      created_at: at,
    });

  const send = (
    payload: string,
    signature: string | null = createHmac('sha256', SECRET).update(payload).digest('hex'),
  ) =>
    fetch(`${w.server.url}/api/webhooks/razorpay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(signature ? { 'X-Razorpay-Signature': signature } : {}),
      },
      body: payload,
    });
  const info = async () => (await (await w.owner.get('/api/w/acme/billing')).json()) as BillingInfo;

  it('upgrades on activation, drops to Free on cancellation, and ignores a replayed old event', async () => {
    expect((await send(body('subscription.activated', 'active', {}, now))).status).toBe(200);
    expect((await info()).plan).toBe('pro');
    expect((await info()).manage).toBe('cancel');

    const cancelled = body('subscription.cancelled', 'cancelled', {}, now + 100);
    await send(cancelled);
    expect((await info()).plan).toBe('free');

    // The activation again (same bytes): a duplicate, and an older event anyway
    const replay = await send(body('subscription.activated', 'active', {}, now));
    expect((await replay.json()) as { result: string }).toMatchObject({ result: 'duplicate' });
    expect((await info()).plan).toBe('free');
  });

  it('keeps Pro while a charge is being retried, and drops it when the retries run out', async () => {
    await send(body('subscription.activated', 'active', {}, now));
    await send(body('subscription.pending', 'pending', {}, now + 10));
    expect((await info()).plan).toBe('pro');
    await send(body('subscription.halted', 'halted', {}, now + 20));
    expect((await info()).plan).toBe('free');
  });

  it('refuses a forged or unsigned webhook and a Stripe-style header, changing nothing', async () => {
    const payload = body('subscription.activated', 'active');
    expect((await send(payload, 'f'.repeat(64))).status).toBe(400);
    expect((await send(payload, null)).status).toBe(400);
    const wrongHeader = await fetch(`${w.server.url}/api/webhooks/razorpay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': createHmac('sha256', SECRET).update(payload).digest('hex'),
      },
      body: payload,
    });
    expect(wrongHeader.status).toBe(400);
    expect((await info()).plan).toBe('free');
  });

  it('answers 200 for events about subscriptions that are not ours', async () => {
    const res = await send(
      body('subscription.charged', 'active', { notes: [], customer_id: 'cust_unknown' }),
    );
    expect(res.status).toBe(200);
    expect((await info()).plan).toBe('free');
  });
});
