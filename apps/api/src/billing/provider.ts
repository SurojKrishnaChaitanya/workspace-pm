import type { SubscriptionStatus } from '@app/shared';

/**
 * What the app needs from a payment provider, in the app's own words. Only stripe-provider.ts
 * knows Stripe exists; everything else (and every test) uses this, so the rest of the code can be
 * tested without a network and a provider could be swapped.
 */
export interface BillingProvider {
  /** Which provider this is (shown nowhere; used to pick the webhook route and in logs) */
  name: 'stripe' | 'razorpay';
  /** How an owner manages a subscription: a hosted page (`createPortal`) or our own cancel button */
  manage: 'portal' | 'cancel';

  /** A hosted page where the workspace owner pays. Returns the address to send the browser to. */
  createCheckout(input: {
    workspaceId: string;
    /** Reuse the customer if the workspace has paid before */
    customerId: string | null;
    customerEmail: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ url: string }>;

  /** A hosted page to change card, see invoices or cancel */
  createPortal?(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;

  /**
   * Cancels at the end of the paid period and returns what the provider now says about the
   * subscription. For providers with no hosted portal.
   */
  cancelSubscription?(input: { subscriptionId: string }): Promise<SubscriptionSnapshot>;

  /**
   * Checks that a webhook really comes from the provider (its signature over the exact bytes we
   * received) and turns it into one of our events. Throws InvalidWebhookError when it is not
   * genuine, too old, or not understood at all.
   */
  parseWebhook(rawBody: Buffer, signature: string | undefined): BillingEvent;
}

/** What a provider says about a subscription right now */
export interface SubscriptionSnapshot {
  customerId: string;
  subscriptionId: string;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

export class InvalidWebhookError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'InvalidWebhookError';
  }
}

interface EventBase {
  /** The provider's id for this event; the same event can be delivered more than once */
  id: string;
  /** When the provider created it. Used to ignore an old event that arrives late. */
  createdAt: Date;
}

export type BillingEvent =
  | (EventBase & {
      type: 'checkout_completed';
      workspaceId: string;
      customerId: string;
      subscriptionId: string;
    })
  | (EventBase & {
      type: 'subscription_changed';
      /** From the metadata we put on the subscription; null if it is not ours */
      workspaceId: string | null;
      customerId: string;
      subscriptionId: string;
      status: SubscriptionStatus;
      currentPeriodEnd: Date | null;
      cancelAtPeriodEnd: boolean;
    })
  /** Genuine, but nothing we act on (the provider sends many kinds of events) */
  | (EventBase & { type: 'ignored' });
