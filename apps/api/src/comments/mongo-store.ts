import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { CommentModel } from './models.js';
import type { CommentDoc } from './models.js';
import type { CommentRecord, CommentStore } from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toComment(doc: WithId<CommentDoc>): CommentRecord {
  return {
    id: doc._id.toString(),
    tenantId: doc.tenantId.toString(),
    taskId: doc.taskId.toString(),
    authorId: doc.authorId.toString(),
    body: doc.body,
    createdAt: doc.createdAt,
    editedAt: doc.editedAt ?? null,
  };
}

const validId = (id: string) => mongoose.isValidObjectId(id);

/** Creates the collection and builds its indexes. */
export async function initCommentModels(): Promise<void> {
  await CommentModel.init();
}

/**
 * Every query is restricted to the current workspace by the tenant plugin on CommentModel, and
 * to one task by the filter.
 */
export function createMongoCommentStore(): CommentStore {
  return {
    async create(input) {
      const doc = await CommentModel.create(input);
      return toComment(doc.toObject() as WithId<CommentDoc>);
    },

    async list({ taskId, offset, limit }) {
      if (!validId(taskId)) return [];
      const docs = await CommentModel.find({ taskId })
        .sort({ createdAt: 1, _id: 1 })
        .skip(offset)
        .limit(limit)
        .lean<WithId<CommentDoc>[]>();
      return docs.map(toComment);
    },

    async count(taskId) {
      if (!validId(taskId)) return 0;
      return CommentModel.countDocuments({ taskId });
    },

    async findById(taskId, commentId) {
      if (!validId(taskId) || !validId(commentId)) return null;
      const doc = await CommentModel.findOne({ _id: commentId, taskId }).lean<WithId<CommentDoc>>();
      return doc ? toComment(doc) : null;
    },

    async updateBody(taskId, commentId, body, editedAt) {
      if (!validId(taskId) || !validId(commentId)) return null;
      const doc = await CommentModel.findOneAndUpdate(
        { _id: commentId, taskId },
        { $set: { body, editedAt } },
        { new: true },
      ).lean<WithId<CommentDoc>>();
      return doc ? toComment(doc) : null;
    },

    async delete(taskId, commentId) {
      if (!validId(taskId) || !validId(commentId)) return false;
      const result = await CommentModel.deleteOne({ _id: commentId, taskId });
      return result.deletedCount === 1;
    },

    async deleteByTask(taskId) {
      if (!validId(taskId)) return;
      await CommentModel.deleteMany({ taskId });
    },
  };
}
