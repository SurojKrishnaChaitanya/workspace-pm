import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';
import type { AuditDetails } from '@app/shared';
import { getContext } from '../tenancy/context.js';
import { tenantPlugin } from '../tenancy/tenant-plugin.js';
import { AUDIT_RETENTION_DAYS } from './store.js';

export interface AuditEventDoc {
  tenantId: Types.ObjectId;
  action: string;
  actorId: Types.ObjectId;
  actorRole: string;
  targetType: string;
  targetId: string;
  targetLabel: string | null;
  details: AuditDetails;
  createdAt: Date;
}

const auditSchema = new Schema<AuditEventDoc>(
  {
    action: { type: String, required: true },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    actorRole: { type: String, required: true },
    targetType: { type: String, required: true },
    targetId: { type: String, required: true },
    targetLabel: { type: String, default: null },
    details: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);

auditSchema.plugin(tenantPlugin);

// Append-only, enforced where the data lives: no code path in the app can change or delete an
// event, even by mistake. Only system code (tests cleaning up) may.
const FORBIDDEN_OPS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;
for (const op of FORBIDDEN_OPS) {
  auditSchema.pre(op, function () {
    if (getContext()?.kind === 'system') return;
    throw new Error('Audit events cannot be changed or deleted');
  });
}

// The feed: one workspace, newest first, optionally narrowed by action or by person
auditSchema.index({ tenantId: 1, _id: -1 });
auditSchema.index({ tenantId: 1, action: 1, _id: -1 });
auditSchema.index({ tenantId: 1, actorId: 1, _id: -1 });
// MongoDB deletes events once they are older than the retention period
auditSchema.index({ createdAt: 1 }, { expireAfterSeconds: AUDIT_RETENTION_DAYS * 24 * 60 * 60 });

export const AuditEventModel = model<AuditEventDoc>('AuditEvent', auditSchema);
