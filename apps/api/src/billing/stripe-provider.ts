import { SUBSCRIPTION_STATUSES } from '@app/shared';
import type { SubscriptionStatus } from '@app/shared';
import Stripe from 'stripe';
import { InvalidWebhookError } from './provider.js';
import type { BillingEvent, BillingProvider } from './provider.js';

export interface StripeProviderOptions {
  secretKey: string;
  webhookSecret: string;
  /** The id of the recurring Pro price (price_...) made in the Stripe dashboard */
  priceId: string;
  /** Only for tests: a stand-in for Stripe's API client */
  client?: Pick<Stripe, 'checkout' | 'billingPortal'>;
}

const isStatus = (value: unknown): value is SubscriptionStatus =>
  (SUBSCRIPTION_STATUSES as readonly unknown[]).includes(value);

/** A Stripe field that is either an id or the whole object (when "expanded") */
const idOf = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === 'string' ? value : (value?.id ?? null);

/**
 * Newer Stripe versions keep the paid-until date on the subscription's items, older ones on the
 * subscription itself. Read both, so an account on either keeps working.
 */
function periodEnd(subscription: Stripe.Subscription): Date | null {
  const onItem = subscription.items?.data?.[0]?.current_period_end;
  const onSubscription = (subscription as unknown as { current_period_end?: number })
    .current_period_end;
  const seconds = onItem ?? onSubscription;
  return typeof seconds === 'number' ? new Date(seconds * 1000) : null;
}

export function createStripeProvider(options: StripeProviderOptions): BillingProvider {
  // The key goes only to the Stripe library. Never log it, never put it in an error message.
  const stripe = new Stripe(options.secretKey, { maxNetworkRetries: 2, timeout: 15_000 });
  const api = options.client ?? stripe;

  return {
    name: 'stripe',
    manage: 'portal',
    async createCheckout({ workspaceId, customerId, customerEmail, successUrl, cancelUrl }) {
      const session = await api.checkout.sessions.create({
        mode: 'subscription',
        line_items: [{ price: options.priceId, quantity: 1 }],
        success_url: successUrl,
        cancel_url: cancelUrl,
        client_reference_id: workspaceId,
        // Reuse the customer if there is one; otherwise Stripe makes one from this email
        ...(customerId ? { customer: customerId } : { customer_email: customerEmail }),
        // On the subscription itself, so every later event about it says which workspace it is for
        subscription_data: { metadata: { workspaceId } },
        metadata: { workspaceId },
      });
      if (!session.url) throw new Error('Stripe returned no checkout address');
      return { url: session.url };
    },

    async createPortal({ customerId, returnUrl }) {
      const session = await api.billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
      });
      return { url: session.url };
    },

    parseWebhook(rawBody, signature) {
      if (!signature) throw new InvalidWebhookError('Missing signature');
      let event: Stripe.Event;
      try {
        // Checks the signature over the exact bytes, and that the event is not too old (5 minutes)
        event = stripe.webhooks.constructEvent(rawBody, signature, options.webhookSecret);
      } catch {
        throw new InvalidWebhookError('Signature does not match');
      }

      const base = { id: event.id, createdAt: new Date(event.created * 1000) };

      switch (event.type) {
        case 'checkout.session.completed': {
          const session = event.data.object;
          const customerId = idOf(session.customer);
          const subscriptionId = idOf(session.subscription);
          const workspaceId = session.client_reference_id ?? session.metadata?.workspaceId ?? null;
          const paid =
            session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
          if (
            session.mode !== 'subscription' ||
            !paid ||
            !customerId ||
            !subscriptionId ||
            !workspaceId
          ) {
            return { ...base, type: 'ignored' };
          }
          return { ...base, type: 'checkout_completed', workspaceId, customerId, subscriptionId };
        }

        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted': {
          const subscription = event.data.object;
          const customerId = idOf(subscription.customer);
          // A deleted subscription arrives with status "canceled"
          const status = isStatus(subscription.status) ? subscription.status : null;
          if (!customerId || !status) return { ...base, type: 'ignored' };
          return {
            ...base,
            type: 'subscription_changed',
            workspaceId: subscription.metadata?.workspaceId ?? null,
            customerId,
            subscriptionId: subscription.id,
            status,
            currentPeriodEnd: periodEnd(subscription),
            // Cancelling "at the end of the period" is shown either way Stripe records it
            cancelAtPeriodEnd: subscription.cancel_at_period_end || subscription.cancel_at !== null,
          } satisfies BillingEvent;
        }

        default:
          return { ...base, type: 'ignored' };
      }
    },
  };
}
