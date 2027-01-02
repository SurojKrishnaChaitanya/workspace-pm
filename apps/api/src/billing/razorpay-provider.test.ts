import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { InvalidWebhookError } from './provider.js';
import { createRazorpayProvider } from './razorpay-provider.js';

// Offline: signatures are computed here with the documented rule (HMAC-SHA256 of the raw body,
// hex), and the network is a stand-in. All keys are made up.
const WEBHOOK_SECRET = 'made-up-webhook-secret';
const NOW = new Date('2026-06-01T12:00:00Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);

const sign = (body: string, secret = WEBHOOK_SECRET) =>
  createHmac('sha256', secret).update(body).digest('hex');

function provider(fetchImpl?: unknown) {
  return createRazorpayProvider({
    keyId: 'rzp_test_madeup',
    keySecret: 'made-up-key-secret',
    webhookSecret: WEBHOOK_SECRET,
    planId: 'plan_madeupplan0001',
    fetch: fetchImpl as typeof fetch,
    now: () => NOW,
  });
}

const entity = (over: Record<string, unknown> = {}) => ({
  id: 'sub_1',
  entity: 'subscription',
  plan_id: 'plan_madeupplan0001',
  customer_id: 'cust_1',
  status: 'active',
  current_start: NOW_S,
  current_end: NOW_S + 86_400,
  notes: { workspaceId: 'ws_1' },
  has_scheduled_changes: false,
  ...over,
});
const event = (name: string, over: Record<string, unknown> = {}, createdAt = NOW_S) =>
  JSON.stringify({
    entity: 'event',
    event: name,
    contains: ['subscription'],
    payload: { subscription: { entity: entity(over) } },
    created_at: createdAt,
  });
const parse = (body: string, signature: string | null = sign(body)) =>
  provider().parseWebhook(Buffer.from(body), signature ?? undefined);

describe('Razorpay provider: webhooks', () => {
  it('accepts a genuine subscription event and normalises it', () => {
    expect(parse(event('subscription.activated'))).toMatchObject({
      type: 'subscription_changed',
      workspaceId: 'ws_1',
      customerId: 'cust_1',
      subscriptionId: 'sub_1',
      status: 'active',
      currentPeriodEnd: new Date((NOW_S + 86_400) * 1000),
      cancelAtPeriodEnd: false,
      createdAt: new Date(NOW_S * 1000),
    });
  });

  it('refuses a missing, wrong or truncated signature and a body changed after signing', () => {
    const body = event('subscription.activated');
    expect(() => parse(body, null)).toThrow(InvalidWebhookError);
    expect(() => parse(body, 'abc')).toThrow(InvalidWebhookError);
    expect(() => parse(body, sign(body, 'another-secret'))).toThrow(InvalidWebhookError);
    expect(() => parse(body, sign(body).slice(0, 20))).toThrow(InvalidWebhookError);
    const tampered = body.replace('ws_1', 'ws_2');
    expect(() => parse(tampered, sign(body))).toThrow(InvalidWebhookError);
  });

  it('refuses a signed body that is not JSON, has no timestamp, or is too old', () => {
    expect(() => parse('not json')).toThrow(InvalidWebhookError);
    expect(() => parse(JSON.stringify({ event: 'subscription.activated' }))).toThrow(
      InvalidWebhookError,
    );
    expect(() => parse(event('subscription.activated', {}, NOW_S - 3 * 86_400))).toThrow(
      InvalidWebhookError,
    );
  });

  it('gives a repeated delivery the same id, and a different event a different one', () => {
    const a = event('subscription.activated');
    const b = event('subscription.charged');
    expect(parse(a).id).toBe(parse(a).id);
    expect(parse(a).id).not.toBe(parse(b).id);
    expect(parse(a).id.startsWith('rzp_')).toBe(true);
  });

  it.each([
    ['authenticated', 'incomplete'],
    ['active', 'active'],
    ['pending', 'past_due'],
    ['halted', 'unpaid'],
    ['paused', 'paused'],
    ['cancelled', 'canceled'],
    ['completed', 'canceled'],
    ['expired', 'incomplete_expired'],
  ])('maps Razorpay status %s to %s', (razorpay, ours) => {
    expect(parse(event('subscription.updated', { status: razorpay }))).toMatchObject({
      status: ours,
    });
  });

  it('ignores states and events it does not use, and payloads that are not subscriptions', () => {
    expect(parse(event('subscription.updated', { status: 'created' })).type).toBe('ignored');
    expect(parse(event('subscription.updated', { status: 'mystery' })).type).toBe('ignored');
    const payment = JSON.stringify({ event: 'payment.captured', payload: {}, created_at: NOW_S });
    expect(parse(payment).type).toBe('ignored');
    const empty = JSON.stringify({ event: 'subscription.charged', payload: {}, created_at: NOW_S });
    expect(parse(empty).type).toBe('ignored');
  });

  it('has no workspace for a subscription that is not ours (no notes, or an empty list)', () => {
    for (const notes of [[], {}, null, { other: 'x' }]) {
      expect(parse(event('subscription.charged', { notes }))).toMatchObject({
        type: 'subscription_changed',
        workspaceId: null,
      });
    }
  });

  it('shows a scheduled cancellation, and copes with no customer or period yet', () => {
    expect(parse(event('subscription.updated', { has_scheduled_changes: true }))).toMatchObject({
      cancelAtPeriodEnd: true,
    });
    expect(
      parse(event('subscription.authenticated', { customer_id: null, current_end: null })),
    ).toMatchObject({
      customerId: '',
      currentPeriodEnd: null,
    });
  });
});

describe('Razorpay provider: calls', () => {
  const respond = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it('creates a subscription for the Pro plan, tagged with the workspace, and returns the payment link', async () => {
    const doFetch = respond({ id: 'sub_1', short_url: 'https://rzp.io/i/abc' });
    const out = await provider(doFetch).createCheckout({
      workspaceId: 'ws_1',
      customerId: null,
      customerEmail: 'owner@example.com',
      successUrl: 'unused',
      cancelUrl: 'unused',
    });
    expect(out).toEqual({ url: 'https://rzp.io/i/abc' });

    const [url, init] = doFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.razorpay.com/v1/subscriptions');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe(
      `Basic ${Buffer.from('rzp_test_madeup:made-up-key-secret').toString('base64')}`,
    );
    expect(JSON.parse(init.body as string)).toMatchObject({
      plan_id: 'plan_madeupplan0001',
      total_count: 120,
      notes: { workspaceId: 'ws_1' },
      notify_info: { notify_email: 'owner@example.com' },
    });
  });

  it('fails without leaking the response when Razorpay refuses, or returns no link', async () => {
    const refused = respond({ error: { description: 'secret detail echo' } }, 400);
    const error = await provider(refused)
      .createCheckout({
        workspaceId: 'ws_1',
        customerId: null,
        customerEmail: 'a@b.co',
        successUrl: '',
        cancelUrl: '',
      })
      .catch((e: unknown) => e);
    expect(String(error)).toMatch(/400/);
    expect(String(error)).not.toContain('secret detail echo');
    expect(String(error)).not.toContain('made-up-key-secret');

    await expect(
      provider(respond({ id: 'sub_1' })).createCheckout({
        workspaceId: 'ws_1',
        customerId: null,
        customerEmail: 'a@b.co',
        successUrl: '',
        cancelUrl: '',
      }),
    ).rejects.toThrow(/no payment link/);
  });

  it('cancels at the end of the paid period and reports the subscription as ending, still active', async () => {
    const doFetch = respond(entity({ status: 'active', has_scheduled_changes: false }));
    const snapshot = await provider(doFetch).cancelSubscription?.({ subscriptionId: 'sub_1' });
    const [url, init] = doFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.razorpay.com/v1/subscriptions/sub_1/cancel');
    expect(JSON.parse(init.body as string)).toEqual({ cancel_at_cycle_end: true });
    expect(snapshot).toMatchObject({
      subscriptionId: 'sub_1',
      status: 'active',
      cancelAtPeriodEnd: true,
    });
  });

  it('refuses an odd cancel response, and has no portal', async () => {
    await expect(
      provider(respond({ nothing: true })).cancelSubscription?.({ subscriptionId: 'sub_1' }),
    ).rejects.toThrow(/unexpected/);
    expect(provider().createPortal).toBeUndefined();
    expect(provider().manage).toBe('cancel');
  });
});
