import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';
import { tenantPlugin } from '../tenancy/tenant-plugin.js';

export interface CommentDoc {
  tenantId: Types.ObjectId;
  taskId: Types.ObjectId;
  authorId: Types.ObjectId;
  body: string;
  editedAt: Date | null;
  createdAt: Date;
}

const commentSchema = new Schema<CommentDoc>(
  {
    taskId: { type: Schema.Types.ObjectId, ref: 'Task', required: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    body: { type: String, required: true },
    editedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

commentSchema.plugin(tenantPlugin);

// One task's comments, oldest first
commentSchema.index({ tenantId: 1, taskId: 1, createdAt: 1, _id: 1 });

export const CommentModel = model<CommentDoc>('Comment', commentSchema);
