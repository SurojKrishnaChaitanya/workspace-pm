import { PLANS, ROLES } from '@app/shared';
import type { Plan, Role } from '@app/shared';
import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';

// Tenant and Membership are GLOBAL collections: they describe workspaces themselves, so they
// must not use the tenantId plugin. (Membership has a tenantId field, but it is data we query
// on purpose, to find which workspaces a user belongs to.)

export interface TenantDoc {
  name: string;
  slug: string;
  ownerId: Types.ObjectId;
  plan: Plan;
  createdAt: Date;
  updatedAt: Date;
}

const tenantSchema = new Schema<TenantDoc>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    plan: { type: String, enum: [...PLANS], default: 'free' },
  },
  { timestamps: true },
);

export interface MembershipDoc {
  tenantId: Types.ObjectId;
  userId: Types.ObjectId;
  /** Roles live here, on the membership, never on the user: one person can be Owner in one workspace and Viewer in another. */
  role: Role;
  joinedAt: Date;
}

const membershipSchema = new Schema<MembershipDoc>({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  role: { type: String, enum: [...ROLES], required: true },
  joinedAt: { type: Date, default: Date.now },
});

// A person can join a workspace only once; also serves "what is my role in this workspace?"
membershipSchema.index({ tenantId: 1, userId: 1 }, { unique: true });

export const TenantModel = model<TenantDoc>('Tenant', tenantSchema);
export const MembershipModel = model<MembershipDoc>('Membership', membershipSchema);
