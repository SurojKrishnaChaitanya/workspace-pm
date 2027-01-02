import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { SubscriptionStatus } from '@app/shared';
import { InvalidWebhookError } from './provider.js';
import type { BillingEvent, BillingProvider, SubscriptionSnapshot } from './provider.js';

const API = 'https://api.razorpay.com/v1';
/** Razorpay needs a number of billing cycles up front: 10 years of monthly charges */
const TOTAL_COUNT = 120;
/** A webhook older than this is refused outright (replay). Razorpay retries for up to 24 hours. */
const MAX_AGE_SECONDS = 24 * 60 * 60 + 600;

export interface RazorpayProviderOptions {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  /** The Pro plan made in the Razorpay dashboard (plan_...). Its price and currency live there. */
  planId: string;
  /** For tests: a stand-in network */
  fetch?: typeof fetch;
  now?: () => Date;
}

/** Razorpay's subscription states, in our words. */
const STATUS: Record<string, SubscriptionStatus | undefined> = {
  // Card authorised, first charge still to come: not paid yet
  authenticated: 'incomplete',
  active: 'active',
  // A charge failed and Razorpay is retrying: like "past due", Pro stays for now
  pending: 'past_due',
  // Retries exhausted
  halted: 'unpaid',
  paused: 'paused',
  cancelled: 'canceled',
  completed: 'canceled',
  expired: 'incomplete_expired',
};

interface SubscriptionEntity {
  id?: unknown;
  customer_id?: unknown;
  status?: unknown;
  current_end?: unknown;
  has_scheduled_changes?: unknown;
  notes?: unknown;
}

function workspaceIdOf(notes: unknown): string | null {
  // Razorpay sends an empty list [] when there are no notes
  if (typeof notes !== 'object' || notes === null || Array.isArray(notes)) return null;
  const value = (notes as Record<string, unknown>)['workspaceId'];
  return typeof value === 'string' && value !== '' ? value : null;
}

function snapshotOf(entity: SubscriptionEntity): SubscriptionSnapshot | null {
  const status = typeof entity.status === 'string' ? STATUS[entity.status] : undefined;
  if (typeof entity.id !== 'string' || !status) return null;
  return {
    subscriptionId: entity.id,
    customerId: typeof entity.customer_id === 'string' ? entity.customer_id : '',
    status,
    currentPeriodEnd:
      typeof entity.current_end === 'number' ? new Date(entity.current_end * 1000) : null,
    // After "cancel at the end of the cycle" the subscription stays active with a scheduled change
    cancelAtPeriodEnd: entity.has_scheduled_changes === true,
  };
}

function safeEqualHex(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Razorpay (India). Pay through Razorpay's hosted subscription page; there is no customer portal,
 * so cancelling is a button in our own billing page. The keys go only into the Authorization
 * header of calls to api.razorpay.com; nothing the API or a webhook returns is ever logged.
 */
export function createRazorpayProvider(options: RazorpayProviderOptions): BillingProvider {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const auth = `Basic ${Buffer.from(`${options.keyId}:${options.keySecret}`).toString('base64')}`;

  async function call(path: string, body: unknown): Promise<Record<string, unknown>> {
    const response = await doFetch(`${API}${path}`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    // Not the body: error bodies can echo what we sent
    if (!response.ok)
      throw new Error(`Razorpay answered ${response.status} for ${path.split('/')[1]}`);
    return (await response.json()) as Record<string, unknown>;
  }

  return {
    name: 'razorpay',
    manage: 'cancel',

    async createCheckout({ workspaceId, customerEmail }) {
      const subscription = await call('/subscriptions', {
        plan_id: options.planId,
        total_count: TOTAL_COUNT,
        quantity: 1,
        customer_notify: 1,
        // Comes back on every webhook about this subscription: how we know whose it is
        notes: { workspaceId },
        notify_info: { notify_email: customerEmail },
      });
      const url = subscription['short_url'];
      if (typeof url !== 'string' || url === '')
        throw new Error('Razorpay returned no payment link');
      return { url };
    },

    async cancelSubscription({ subscriptionId }) {
      // At the end of the paid period: the customer keeps what they paid for
      const entity = await call(`/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
        cancel_at_cycle_end: true,
      });
      const snapshot = snapshotOf(entity as SubscriptionEntity);
      if (!snapshot) throw new Error('Razorpay returned an unexpected subscription');
      // If Razorpay says nothing is scheduled but the call worked, the intent is still "ends at period end"
      return {
        ...snapshot,
        cancelAtPeriodEnd: snapshot.status === 'active' ? true : snapshot.cancelAtPeriodEnd,
      };
    },

    parseWebhook(rawBody, signature): BillingEvent {
      if (!signature) throw new InvalidWebhookError('missing signature');
      // HMAC-SHA256 of the exact body, hex, keyed with the webhook secret from the dashboard
      const expected = createHmac('sha256', options.webhookSecret).update(rawBody).digest('hex');
      if (!safeEqualHex(expected, signature.trim())) throw new InvalidWebhookError('bad signature');

      let event: Record<string, unknown>;
      try {
        event = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      } catch {
        throw new InvalidWebhookError('not json');
      }

      const created = typeof event['created_at'] === 'number' ? event['created_at'] : null;
      if (created === null) throw new InvalidWebhookError('no timestamp');
      if (now().getTime() / 1000 - created > MAX_AGE_SECONDS) {
        throw new InvalidWebhookError('too old');
      }

      // A redelivery has the very same bytes, so the same id: that is what makes it idempotent
      const base = {
        id: `rzp_${createHash('sha256').update(rawBody).digest('hex').slice(0, 40)}`,
        createdAt: new Date(created * 1000),
      };

      const name = event['event'];
      if (typeof name !== 'string' || !name.startsWith('subscription.')) {
        return { ...base, type: 'ignored' };
      }
      const payload = event['payload'] as
        { subscription?: { entity?: SubscriptionEntity } } | undefined;
      const entity = payload?.subscription?.entity;
      const snapshot = entity ? snapshotOf(entity) : null;
      if (!entity || !snapshot) return { ...base, type: 'ignored' };

      return {
        ...base,
        type: 'subscription_changed',
        workspaceId: workspaceIdOf(entity.notes),
        ...snapshot,
      };
    },
  };
}
