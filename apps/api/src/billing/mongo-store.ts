import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { BillingEventModel, BillingModel } from './models.js';
import type { BillingDoc } from './models.js';
import type { BillingRecord, BillingStore } from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

const isDuplicateKey = (err: unknown) => (err as { code?: number } | null)?.code === 11000;

function toRecord(doc: WithId<BillingDoc>): BillingRecord {
  return {
    workspaceId: doc.workspaceId.toString(),
    customerId: doc.customerId ?? null,
    subscriptionId: doc.subscriptionId ?? null,
    status: doc.status ?? null,
    currentPeriodEnd: doc.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: doc.cancelAtPeriodEnd ?? false,
    lastEventAt: doc.lastEventAt ?? null,
  };
}

export async function initBillingModels(): Promise<void> {
  await Promise.all([BillingModel.init(), BillingEventModel.init()]);
}

export function createMongoBillingStore(): BillingStore {
  const read = async (workspaceId: string): Promise<BillingRecord | null> => {
    if (!mongoose.isValidObjectId(workspaceId)) return null;
    const doc = await BillingModel.findOne({ workspaceId }).lean<WithId<BillingDoc>>();
    return doc ? toRecord(doc) : null;
  };
  const mustRead = async (workspaceId: string): Promise<BillingRecord> => {
    const record = await read(workspaceId);
    if (!record) throw new Error('Billing record missing right after writing it');
    return record;
  };

  return {
    get: read,

    async recordCheckout(workspaceId, { customerId, subscriptionId }) {
      try {
        // Matches only when the workspace has no record yet, or one for a DIFFERENT subscription.
        // For the one we already know nothing matches, the upsert collides with the unique
        // workspace id, and we leave the record alone.
        await BillingModel.findOneAndUpdate(
          { workspaceId, subscriptionId: { $ne: subscriptionId } },
          {
            $set: {
              customerId,
              subscriptionId,
              status: 'active',
              currentPeriodEnd: null,
              cancelAtPeriodEnd: false,
              lastEventAt: null,
            },
          },
          { upsert: true },
        );
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
      }
      return mustRead(workspaceId);
    },

    async applySubscription(workspaceId, change, eventAt) {
      try {
        const doc = await BillingModel.findOneAndUpdate(
          {
            workspaceId,
            // Only about the subscription we know (or any, if we know none yet)...
            $and: [
              { $or: [{ subscriptionId: null }, { subscriptionId: change.subscriptionId }] },
              // ...and only if nothing newer was applied
              { $or: [{ lastEventAt: null }, { lastEventAt: { $lte: eventAt } }] },
            ],
          },
          {
            $set: {
              customerId: change.customerId,
              subscriptionId: change.subscriptionId,
              status: change.status,
              currentPeriodEnd: change.currentPeriodEnd,
              cancelAtPeriodEnd: change.cancelAtPeriodEnd,
              lastEventAt: eventAt,
            },
          },
          { upsert: true, new: true },
        ).lean<WithId<BillingDoc>>();
        return { applied: true, record: toRecord(doc as WithId<BillingDoc>) };
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        return { applied: false, record: await mustRead(workspaceId) };
      }
    },

    async findWorkspaceIdByCustomer(customerId) {
      const doc = await BillingModel.findOne({ customerId }).lean<WithId<BillingDoc>>();
      return doc ? doc.workspaceId.toString() : null;
    },

    async wasProcessed(eventId) {
      return (await BillingEventModel.exists({ eventId })) !== null;
    },

    async markProcessed(eventId) {
      try {
        await BillingEventModel.create({ eventId });
      } catch (err) {
        if (!isDuplicateKey(err)) throw err; // already marked: fine
      }
    },
  };
}
