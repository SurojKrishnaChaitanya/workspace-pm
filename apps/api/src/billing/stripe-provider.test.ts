import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { InvalidWebhookError } from './provider.js';
import { createStripeProvider } from './stripe-provider.js';

// Everything here is offline: signatures are made with Stripe's own test helper, and the API
// client is a stand-in. The secrets below are made up.
const SECRET = 'whsec_test_secret_for_unit_tests';
const NOW = Math.floor(Date.now() / 1000);

function signed(event: object, secret = SECRET) {
  const payload = JSON.stringify(event);
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  return { body: Buffer.from(payload), header };
}

const provider = (client?: unknown) =>
  createStripeProvider({
    secretKey: 'sk_test_made_up',
    webhookSecret: SECRET,
    priceId: 'price_pro',
    client: client as never,
  });

const checkoutEvent = (over: Record<string, unknown> = {}) => ({
  id: 'evt_checkout',
  object: 'event',
  type: 'checkout.session.completed',
  created: NOW,
  data: {
    object: {
      id: 'cs_1',
      object: 'checkout.session',
      mode: 'subscription',
      payment_status: 'paid',
      customer: 'cus_1',
      subscription: 'sub_1',
      client_reference_id: 'ws_1',
      metadata: {},
      ...over,
    },
  },
});

const subscriptionEvent = (
  type: string,
  over: Record<string, unknown> = {},
  eventOver: Record<string, unknown> = {},
) => ({
  id: 'evt_sub',
  object: 'event',
  type,
  created: NOW,
  ...eventOver,
  data: {
    object: {
      id: 'sub_1',
      object: 'subscription',
      customer: 'cus_1',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      metadata: { workspaceId: 'ws_1' },
      items: { data: [{ current_period_end: NOW + 86_400 }] },
      ...over,
    },
  },
});

describe('Stripe provider: webhooks', () => {
  it('accepts a genuine event and normalises a completed checkout', () => {
    const { body, header } = signed(checkoutEvent());
    expect(provider().parseWebhook(body, header)).toEqual({
      id: 'evt_checkout',
      createdAt: new Date(NOW * 1000),
      type: 'checkout_completed',
      workspaceId: 'ws_1',
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
    });
  });

  it('refuses a missing signature, a wrong secret and a body changed after signing', () => {
    const { body, header } = signed(checkoutEvent());
    expect(() => provider().parseWebhook(body, undefined)).toThrow(InvalidWebhookError);
    expect(() => provider().parseWebhook(body, 'garbage')).toThrow(InvalidWebhookError);

    const forged = signed(checkoutEvent(), 'whsec_someone_else');
    expect(() => provider().parseWebhook(forged.body, forged.header)).toThrow(InvalidWebhookError);

    const tampered = Buffer.from(body.toString().replace('ws_1', 'ws_2'));
    expect(() => provider().parseWebhook(tampered, header)).toThrow(InvalidWebhookError);
  });

  it('refuses a genuine signature that is too old (replay)', () => {
    const payload = JSON.stringify(checkoutEvent());
    const header = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: SECRET,
      timestamp: NOW - 3600,
    });
    expect(() => provider().parseWebhook(Buffer.from(payload), header)).toThrow(
      InvalidWebhookError,
    );
  });

  it('does not act on an unpaid checkout, a one-off payment or one without a workspace', () => {
    for (const over of [
      { payment_status: 'unpaid' },
      { mode: 'payment' },
      { client_reference_id: null },
      { subscription: null },
    ]) {
      const { body, header } = signed(checkoutEvent(over));
      expect(provider().parseWebhook(body, header).type).toBe('ignored');
    }
  });

  it('turns subscription events into one shape, reading the period end from the item', () => {
    for (const type of [
      'customer.subscription.created',
      'customer.subscription.updated',
      'customer.subscription.deleted',
    ]) {
      const { body, header } = signed(subscriptionEvent(type));
      expect(provider().parseWebhook(body, header)).toMatchObject({
        type: 'subscription_changed',
        workspaceId: 'ws_1',
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
        status: 'active',
        currentPeriodEnd: new Date((NOW + 86_400) * 1000),
        cancelAtPeriodEnd: false,
      });
    }
  });

  it('reads the period end from the subscription when an older API puts it there', () => {
    const { body, header } = signed(
      subscriptionEvent('customer.subscription.updated', {
        items: { data: [] },
        current_period_end: NOW + 100,
      }),
    );
    expect(provider().parseWebhook(body, header)).toMatchObject({
      currentPeriodEnd: new Date((NOW + 100) * 1000),
    });
  });

  it('shows a cancellation at the end of the period, however Stripe records it', () => {
    for (const over of [{ cancel_at_period_end: true }, { cancel_at: NOW + 500 }]) {
      const { body, header } = signed(subscriptionEvent('customer.subscription.updated', over));
      expect(provider().parseWebhook(body, header)).toMatchObject({ cancelAtPeriodEnd: true });
    }
  });

  it('has no workspace for a subscription that is not ours, and ignores unknown kinds of event', () => {
    const noMeta = signed(subscriptionEvent('customer.subscription.updated', { metadata: {} }));
    expect(provider().parseWebhook(noMeta.body, noMeta.header)).toMatchObject({
      type: 'subscription_changed',
      workspaceId: null,
    });
    const other = signed({
      id: 'evt_x',
      object: 'event',
      type: 'invoice.paid',
      created: NOW,
      data: { object: {} },
    });
    expect(provider().parseWebhook(other.body, other.header).type).toBe('ignored');
    const odd = signed(subscriptionEvent('customer.subscription.updated', { status: 'mystery' }));
    expect(provider().parseWebhook(odd.body, odd.header).type).toBe('ignored');
  });
});

describe('Stripe provider: hosted pages', () => {
  it('starts a subscription checkout for the Pro price, tagged with the workspace', async () => {
    const create = vi.fn().mockResolvedValue({ url: 'https://checkout.example/session' });
    const out = await provider({ checkout: { sessions: { create } } }).createCheckout({
      workspaceId: 'ws_1',
      customerId: null,
      customerEmail: 'owner@example.com',
      successUrl: 'http://app/ok',
      cancelUrl: 'http://app/no',
    });
    expect(out).toEqual({ url: 'https://checkout.example/session' });
    const args = create.mock.calls[0]?.[0];
    expect(args).toMatchObject({
      mode: 'subscription',
      line_items: [{ price: 'price_pro', quantity: 1 }],
      client_reference_id: 'ws_1',
      customer_email: 'owner@example.com',
      subscription_data: { metadata: { workspaceId: 'ws_1' } },
      success_url: 'http://app/ok',
      cancel_url: 'http://app/no',
    });
    expect(args).not.toHaveProperty('customer');
  });

  it('reuses the customer when there is one, instead of making a second', async () => {
    const create = vi.fn().mockResolvedValue({ url: 'https://checkout.example/s' });
    await provider({ checkout: { sessions: { create } } }).createCheckout({
      workspaceId: 'ws_1',
      customerId: 'cus_1',
      customerEmail: 'owner@example.com',
      successUrl: 'a',
      cancelUrl: 'b',
    });
    const args = create.mock.calls[0]?.[0];
    expect(args).toMatchObject({ customer: 'cus_1' });
    expect(args).not.toHaveProperty('customer_email');
  });

  it('fails clearly when Stripe returns no address', async () => {
    const create = vi.fn().mockResolvedValue({ url: null });
    await expect(
      provider({ checkout: { sessions: { create } } }).createCheckout({
        workspaceId: 'ws_1',
        customerId: null,
        customerEmail: 'a@b.co',
        successUrl: 'a',
        cancelUrl: 'b',
      }),
    ).rejects.toThrow(/no checkout address/);
  });

  it('opens the customer portal and returns to the billing page', async () => {
    const create = vi.fn().mockResolvedValue({ url: 'https://portal.example/p' });
    const out = await provider({ billingPortal: { sessions: { create } } }).createPortal?.({
      customerId: 'cus_1',
      returnUrl: 'http://app/billing',
    });
    expect(out).toEqual({ url: 'https://portal.example/p' });
    expect(create).toHaveBeenCalledWith({ customer: 'cus_1', return_url: 'http://app/billing' });
  });
});
