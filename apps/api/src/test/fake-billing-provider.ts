import { InvalidWebhookError } from '../billing/provider.js';
import type { BillingEvent, BillingProvider } from '../billing/provider.js';

export const FAKE_SIGNATURE = 'valid-signature';

/** What a test sends as a webhook: the event with dates as numbers, so it survives JSON. */
export type WireEvent = Omit<BillingEvent, 'createdAt' | 'currentPeriodEnd'> & {
  createdAt: number;
  currentPeriodEnd?: number | null;
};

/**
 * A stand-in payment provider: no network. A webhook is "genuine" when its signature header is
 * FAKE_SIGNATURE, and its body is a WireEvent as JSON. Records the checkout/portal calls.
 */
export function createFakeBillingProvider(manage: 'portal' | 'cancel' = 'portal') {
  const checkouts: Parameters<BillingProvider['createCheckout']>[0][] = [];
  const portals: { customerId: string; returnUrl: string }[] = [];
  const cancels: string[] = [];
  const state = { failNext: false };

  const provider: BillingProvider = {
    name: 'stripe',
    manage,
    async createCheckout(input) {
      checkouts.push(input);
      if (state.failNext) {
        state.failNext = false;
        throw new Error('provider down');
      }
      return { url: `https://pay.example/checkout/${input.workspaceId}` };
    },
    ...(manage === 'portal'
      ? {
          async createPortal(input: { customerId: string; returnUrl: string }) {
            portals.push(input);
            return { url: `https://pay.example/portal/${input.customerId}` };
          },
        }
      : {
          async cancelSubscription({ subscriptionId }: { subscriptionId: string }) {
            cancels.push(subscriptionId);
            return {
              customerId: 'cus_1',
              subscriptionId,
              status: 'active' as const,
              currentPeriodEnd: new Date(Date.UTC(2027, 1, 1)),
              cancelAtPeriodEnd: true,
            };
          },
        }),
    parseWebhook(rawBody, signature) {
      if (signature !== FAKE_SIGNATURE) throw new InvalidWebhookError('bad signature');
      let wire: WireEvent;
      try {
        wire = JSON.parse(rawBody.toString('utf8')) as WireEvent;
      } catch {
        throw new InvalidWebhookError('not json');
      }
      const event = {
        ...wire,
        createdAt: new Date(wire.createdAt),
        ...('currentPeriodEnd' in wire
          ? { currentPeriodEnd: wire.currentPeriodEnd ? new Date(wire.currentPeriodEnd) : null }
          : {}),
      };
      return event as BillingEvent;
    },
  };

  return { provider, checkouts, portals, cancels, state };
}
