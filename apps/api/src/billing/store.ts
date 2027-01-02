import type { SubscriptionStatus } from '@app/shared';

/** What we know about a workspace's payments. Absent until it first pays. */
export interface BillingRecord {
  workspaceId: string;
  customerId: string | null;
  subscriptionId: string | null;
  status: SubscriptionStatus | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** The time of the newest provider event applied: an older one arriving later is ignored */
  lastEventAt: Date | null;
}

export interface SubscriptionChange {
  customerId: string;
  subscriptionId: string;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

/**
 * Billing data lives in its own collection, not on the workspace, because it is written by
 * webhooks (no user, no workspace in scope) and never shown to ordinary requests as it is.
 * The workspace's `plan` is what the rest of the app reads; the billing service keeps it in step.
 */
export interface BillingStore {
  get(workspaceId: string): Promise<BillingRecord | null>;

  /**
   * The customer has paid for a subscription. Remembers who the customer and subscription are.
   * For a subscription we have not seen before this also sets the status to "active" (and clears
   * an earlier cancelled subscription's dates); for the one we already know it changes nothing,
   * so a repeated delivery cannot undo newer news.
   */
  recordCheckout(
    workspaceId: string,
    input: { customerId: string; subscriptionId: string },
  ): Promise<BillingRecord>;

  /**
   * Applies news about a subscription, unless it is stale: an event older than one already
   * applied, or about a different subscription than the workspace's current one, changes nothing
   * (`applied: false`). Atomic, so two webhooks arriving together cannot overwrite each other.
   */
  applySubscription(
    workspaceId: string,
    change: SubscriptionChange,
    eventAt: Date,
  ): Promise<{ applied: boolean; record: BillingRecord }>;

  /** The workspace a provider customer belongs to, if we know */
  findWorkspaceIdByCustomer(customerId: string): Promise<string | null>;

  /** Webhook events are delivered at least once: remember which ones are done */
  wasProcessed(eventId: string): Promise<boolean>;
  markProcessed(eventId: string): Promise<void>;
}

/** How long a processed event id is remembered (providers retry for days, not months). */
export const PROCESSED_EVENT_TTL_DAYS = 30;
