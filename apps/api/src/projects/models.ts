import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';
import { tenantPlugin } from '../tenancy/tenant-plugin.js';

export interface ProjectDoc {
  tenantId: Types.ObjectId;
  /** Capital letters and digits, e.g. WEB. Unique within a workspace, never changed. */
  key: string;
  name: string;
  description: string;
  /** Board columns live inside the project: they are never read without it and there are few. */
  columns: { _id: Types.ObjectId; name: string }[];
  columnsRev: number;
  taskCounter: number;
  removingColumnId: Types.ObjectId | null;
  removingSince: Date | null;
  archivedAt: Date | null;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const projectSchema = new Schema<ProjectDoc>(
  {
    key: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    columns: [{ name: { type: String, required: true, trim: true } }],
    columnsRev: { type: Number, default: 0 },
    taskCounter: { type: Number, default: 0 },
    removingColumnId: { type: Schema.Types.ObjectId, default: null },
    removingSince: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

projectSchema.plugin(tenantPlugin);

// Task numbers are WEB-12, so a key must identify one project within a workspace
projectSchema.index({ tenantId: 1, key: 1 }, { unique: true });
// The project list: active or archived, oldest first
projectSchema.index({ tenantId: 1, archivedAt: 1, createdAt: 1 });

export const ProjectModel = model<ProjectDoc>('Project', projectSchema);
