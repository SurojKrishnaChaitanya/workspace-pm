import { beforeEach, describe, expect, it } from 'vitest';
import type { SubscriptionChange } from '../billing/store.js';
import type { BillingStore } from '../billing/store.js';

export interface BillingContractContext {
  store: BillingStore;
  /** Makes a workspace id in the right format for this store */
  newId: () => string;
}

const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes));
const change = (overrides: Partial<SubscriptionChange> = {}): SubscriptionChange => ({
  customerId: 'cus_1',
  subscriptionId: 'sub_1',
  status: 'active',
  currentPeriodEnd: at(1000),
  cancelAtPeriodEnd: false,
  ...overrides,
});

/** The behaviour every BillingStore must have: in memory always, MongoDB with TEST_MONGODB_URI. */
export function describeBillingStoreContract(
  name: string,
  setup: () => Promise<BillingContractContext>,
) {
  describe(`${name} follows the BillingStore contract`, () => {
    let store: BillingStore;
    let ws: string;
    let other: string;

    beforeEach(async () => {
      const ctx = await setup();
      store = ctx.store;
      ws = ctx.newId();
      other = ctx.newId();
    });

    it('knows nothing about a workspace that never paid, or an id that is not one', async () => {
      expect(await store.get(ws)).toBeNull();
      expect(await store.get('not-an-id')).toBeNull();
      expect(await store.findWorkspaceIdByCustomer('cus_nobody')).toBeNull();
    });

    describe('checkout', () => {
      it('remembers the customer and subscription, and starts as active', async () => {
        const record = await store.recordCheckout(ws, {
          customerId: 'cus_1',
          subscriptionId: 'sub_1',
        });
        expect(record).toMatchObject({
          workspaceId: ws,
          customerId: 'cus_1',
          subscriptionId: 'sub_1',
          status: 'active',
          cancelAtPeriodEnd: false,
          currentPeriodEnd: null,
          lastEventAt: null,
        });
        expect(await store.get(ws)).toEqual(record);
        expect(await store.findWorkspaceIdByCustomer('cus_1')).toBe(ws);
      });

      it('a repeated delivery for the same subscription changes nothing', async () => {
        await store.recordCheckout(ws, { customerId: 'cus_1', subscriptionId: 'sub_1' });
        await store.applySubscription(ws, change({ status: 'past_due' }), at(5));
        const again = await store.recordCheckout(ws, {
          customerId: 'cus_1',
          subscriptionId: 'sub_1',
        });
        expect(again.status).toBe('past_due');
        expect(again.lastEventAt).toEqual(at(5));
      });

      it('a new subscription after a cancelled one starts fresh', async () => {
        await store.recordCheckout(ws, { customerId: 'cus_1', subscriptionId: 'sub_1' });
        await store.applySubscription(
          ws,
          change({ status: 'canceled', cancelAtPeriodEnd: true }),
          at(5),
        );
        const fresh = await store.recordCheckout(ws, {
          customerId: 'cus_1',
          subscriptionId: 'sub_2',
        });
        expect(fresh).toMatchObject({
          subscriptionId: 'sub_2',
          status: 'active',
          cancelAtPeriodEnd: false,
          currentPeriodEnd: null,
          lastEventAt: null,
        });
      });

      it('keeps workspaces apart', async () => {
        await store.recordCheckout(ws, { customerId: 'cus_1', subscriptionId: 'sub_1' });
        expect(await store.get(other)).toBeNull();
      });
    });

    describe('subscription news', () => {
      it('is applied, with every field', async () => {
        const result = await store.applySubscription(
          ws,
          change({ status: 'trialing', cancelAtPeriodEnd: true }),
          at(3),
        );
        expect(result.applied).toBe(true);
        expect(result.record).toMatchObject({
          workspaceId: ws,
          customerId: 'cus_1',
          subscriptionId: 'sub_1',
          status: 'trialing',
          currentPeriodEnd: at(1000),
          cancelAtPeriodEnd: true,
          lastEventAt: at(3),
        });
      });

      it('creates the record when news comes before the checkout is recorded', async () => {
        expect((await store.applySubscription(ws, change(), at(1))).applied).toBe(true);
        expect((await store.get(ws))?.status).toBe('active');
      });

      it('ignores news older than what was applied, and applies news of the same moment', async () => {
        await store.applySubscription(ws, change({ status: 'active' }), at(10));

        const stale = await store.applySubscription(ws, change({ status: 'canceled' }), at(5));
        expect(stale.applied).toBe(false);
        expect(stale.record.status).toBe('active');
        expect((await store.get(ws))?.lastEventAt).toEqual(at(10));

        const same = await store.applySubscription(ws, change({ status: 'past_due' }), at(10));
        expect(same.applied).toBe(true);
        expect(same.record.status).toBe('past_due');
      });

      it('ignores news about a subscription other than the current one', async () => {
        await store.recordCheckout(ws, { customerId: 'cus_1', subscriptionId: 'sub_2' });
        const old = await store.applySubscription(
          ws,
          change({ subscriptionId: 'sub_1', status: 'canceled' }),
          at(5),
        );
        expect(old.applied).toBe(false);
        expect(old.record).toMatchObject({ subscriptionId: 'sub_2', status: 'active' });
      });

      it('lets two events arriving together settle on the newer one', async () => {
        const results = await Promise.all([
          store.applySubscription(ws, change({ status: 'active' }), at(1)),
          store.applySubscription(ws, change({ status: 'canceled' }), at(2)),
          store.applySubscription(ws, change({ status: 'past_due' }), at(3)),
        ]);
        expect(results.length).toBe(3);
        const record = await store.get(ws);
        expect(record?.status).toBe('past_due');
        expect(record?.lastEventAt).toEqual(at(3));
      });
    });

    describe('events already handled', () => {
      it('remembers them, and marking twice is fine', async () => {
        expect(await store.wasProcessed('evt_1')).toBe(false);
        await store.markProcessed('evt_1');
        await store.markProcessed('evt_1');
        expect(await store.wasProcessed('evt_1')).toBe(true);
        expect(await store.wasProcessed('evt_2')).toBe(false);
      });
    });
  });
}
