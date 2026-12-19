import { INVITABLE_ROLES } from '@app/shared';
import type { InvitableRole } from '@app/shared';
import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';

// Like Tenant and Membership, this collection is queried with an explicit tenantId (see
// InvitationStore), so it does not use the tenantId plugin: the accept-by-token lookup must
// work before the person belongs to any workspace.

export interface InvitationDoc {
  tenantId: Types.ObjectId;
  email: string;
  role: InvitableRole;
  tokenHash: string;
  invitedBy: Types.ObjectId;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

const invitationSchema = new Schema<InvitationDoc>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    role: { type: String, enum: [...INVITABLE_ROLES], required: true },
    tokenHash: { type: String, required: true, unique: true },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
    acceptedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// "Pending invitations of this workspace", newest or oldest first
invitationSchema.index({ tenantId: 1, createdAt: 1 });

export const InvitationModel = model<InvitationDoc>('Invitation', invitationSchema);
