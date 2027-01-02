import { SUBSCRIPTION_STATUSES } from '@app/shared';
import type { SubscriptionStatus } from '@app/shared';
import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';
import { PROCESSED_EVENT_TTL_DAYS } from './store.js';

// GLOBAL models (no tenantPlugin, listed in GLOBAL_MODELS with a reason): payment webhooks
// arrive with no user and no workspace in scope, and look the workspace up themselves.
export interface BillingDoc {
  workspaceId: Types.ObjectId;
  customerId: string | null;
  subscriptionId: string | null;
  status: SubscriptionStatus | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  lastEventAt: Date | null;
}

const billingSchema = new Schema<BillingDoc>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, unique: true },
    customerId: { type: String, default: null },
    subscriptionId: { type: String, default: null },
    status: { type: String, enum: [...SUBSCRIPTION_STATUSES, null], default: null },
    currentPeriodEnd: { type: Date, default: null },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    lastEventAt: { type: Date, default: null },
  },
  { timestamps: true },
);
// "Which workspace is this customer?" Not unique: an old customer id may be replaced
billingSchema.index({ customerId: 1 });

export interface BillingEventDoc {
  eventId: string;
  createdAt: Date;
}

const billingEventSchema = new Schema<BillingEventDoc>(
  { eventId: { type: String, required: true, unique: true } },
  { timestamps: { createdAt: true, updatedAt: false } },
);
billingEventSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: PROCESSED_EVENT_TTL_DAYS * 24 * 60 * 60 },
);

export const BillingModel = model<BillingDoc>('Billing', billingSchema);
export const BillingEventModel = model<BillingEventDoc>('BillingEvent', billingEventSchema);
