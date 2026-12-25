import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';
import { tenantPlugin } from '../tenancy/tenant-plugin.js';

export interface LabelDoc {
  tenantId: Types.ObjectId;
  name: string;
  /** The name in lower case: what "same name" is judged by, so Bug and bug clash. */
  nameKey: string;
  color: string;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const labelSchema = new Schema<LabelDoc>(
  {
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true },
    color: { type: String, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

labelSchema.plugin(tenantPlugin);

// One label per name within a workspace, whatever the capitals
labelSchema.index({ tenantId: 1, nameKey: 1 }, { unique: true });

export const LabelModel = model<LabelDoc>('Label', labelSchema);
