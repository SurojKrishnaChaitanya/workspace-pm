import type { BillingRecord, BillingStore } from '../billing/store.js';

/** The same rules as the MongoDB billing store. Both must pass billing-store-contract.ts. */
export function createMemoryBillingStore(): BillingStore {
  const records = new Map<string, BillingRecord>();
  const processed = new Set<string>();
  const copy = (r: BillingRecord): BillingRecord => ({ ...r });

  return {
    async get(workspaceId) {
      const found = records.get(workspaceId);
      return found ? copy(found) : null;
    },

    async recordCheckout(workspaceId, { customerId, subscriptionId }) {
      const existing = records.get(workspaceId);
      if (!existing || existing.subscriptionId !== subscriptionId) {
        records.set(workspaceId, {
          workspaceId,
          customerId,
          subscriptionId,
          status: 'active',
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          lastEventAt: null,
        });
      }
      return copy(records.get(workspaceId) as BillingRecord);
    },

    async applySubscription(workspaceId, change, eventAt) {
      const existing = records.get(workspaceId);
      const sameSubscription =
        !existing?.subscriptionId || existing.subscriptionId === change.subscriptionId;
      const notStale =
        !existing?.lastEventAt || existing.lastEventAt.getTime() <= eventAt.getTime();
      if (existing && !(sameSubscription && notStale)) {
        return { applied: false, record: copy(existing) };
      }
      const next: BillingRecord = {
        workspaceId,
        customerId: change.customerId,
        subscriptionId: change.subscriptionId,
        status: change.status,
        currentPeriodEnd: change.currentPeriodEnd,
        cancelAtPeriodEnd: change.cancelAtPeriodEnd,
        lastEventAt: eventAt,
      };
      records.set(workspaceId, next);
      return { applied: true, record: copy(next) };
    },

    async findWorkspaceIdByCustomer(customerId) {
      for (const record of records.values())
        if (record.customerId === customerId) return record.workspaceId;
      return null;
    },

    async wasProcessed(eventId) {
      return processed.has(eventId);
    },

    async markProcessed(eventId) {
      processed.add(eventId);
    },
  };
}
