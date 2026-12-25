import { PRIORITIES } from '@app/shared';
import type { Priority } from '@app/shared';
import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';
import { tenantPlugin } from '../tenancy/tenant-plugin.js';

export interface TaskDoc {
  tenantId: Types.ObjectId;
  projectId: Types.ObjectId;
  number: number;
  title: string;
  description: string;
  columnId: Types.ObjectId;
  position: number;
  assigneeId: Types.ObjectId | null;
  priority: Priority;
  dueDate: string | null;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
  labelIds: Types.ObjectId[];
}

const taskSchema = new Schema<TaskDoc>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    number: { type: Number, required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    columnId: { type: Schema.Types.ObjectId, required: true },
    position: { type: Number, required: true },
    assigneeId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    priority: { type: String, enum: [...PRIORITIES], default: 'none' },
    dueDate: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    labelIds: { type: [Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true },
);

taskSchema.plugin(tenantPlugin);

// WEB-12 identifies one task of one project; this also serves the numbered list and its paging
taskSchema.index({ tenantId: 1, projectId: 1, number: 1 }, { unique: true });
// One column of the board, top to bottom
taskSchema.index({ tenantId: 1, projectId: 1, columnId: 1, position: 1 });
// "Assigned to me" within a project
taskSchema.index({ tenantId: 1, projectId: 1, assigneeId: 1 });
taskSchema.index({ tenantId: 1, labelIds: 1 });

export const TaskModel = model<TaskDoc>('Task', taskSchema);
