import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { TaskModel } from './models.js';
import type { TaskDoc } from './models.js';
import type { TaskRecord, TaskStore } from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toTask(doc: WithId<TaskDoc>): TaskRecord {
  return {
    id: doc._id.toString(),
    tenantId: doc.tenantId.toString(),
    projectId: doc.projectId.toString(),
    number: doc.number,
    title: doc.title,
    description: doc.description,
    columnId: doc.columnId.toString(),
    position: doc.position,
    assigneeId: doc.assigneeId ? doc.assigneeId.toString() : null,
    priority: doc.priority,
    dueDate: doc.dueDate ?? null,
    createdBy: doc.createdBy.toString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    labelIds: (doc.labelIds ?? []).map((id) => id.toString()),
  };
}

const validId = (id: string) => mongoose.isValidObjectId(id);

/** Creates the collection and builds its indexes (unique task number per project). */
export async function initTaskModels(): Promise<void> {
  await TaskModel.init();
}

/**
 * Every query below is restricted to the current workspace by the tenant plugin on TaskModel,
 * and to one project by the filter, so none of them can reach another project's tasks.
 */
export function createMongoTaskStore(): TaskStore {
  return {
    async create(input) {
      const doc = await TaskModel.create(input);
      return toTask(doc.toObject() as WithId<TaskDoc>);
    },

    async findById(projectId, taskId) {
      if (!validId(projectId) || !validId(taskId)) return null;
      const doc = await TaskModel.findOne({ _id: taskId, projectId }).lean<WithId<TaskDoc>>();
      return doc ? toTask(doc) : null;
    },

    async list({ projectId, filter, afterNumber, limit }) {
      if (!validId(projectId)) return [];
      if (filter.columnId !== undefined && !validId(filter.columnId)) return [];
      if (typeof filter.assigneeId === 'string' && !validId(filter.assigneeId)) return [];
      if (filter.labelId !== undefined && !validId(filter.labelId)) return [];

      const query: Record<string, unknown> = { projectId };
      if (filter.columnId !== undefined) query.columnId = filter.columnId;
      if (filter.assigneeId !== undefined) query.assigneeId = filter.assigneeId;
      if (filter.priority !== undefined) query.priority = filter.priority;
      // Dates are YYYY-MM-DD text, which sorts the same as the dates themselves
      if (filter.dueBefore !== undefined) query.dueDate = { $ne: null, $lte: filter.dueBefore };
      if (afterNumber !== undefined) query.number = { $gt: afterNumber };

      if (filter.labelId !== undefined) query.labelIds = filter.labelId;

      const docs = await TaskModel.find(query)
        .sort({ number: 1 })
        .limit(limit)
        .lean<WithId<TaskDoc>[]>();
      return docs.map(toTask);
    },

    async listColumn(projectId, columnId) {
      if (!validId(projectId) || !validId(columnId)) return [];
      const docs = await TaskModel.find({ projectId, columnId })
        .sort({ position: 1, number: 1 })
        .lean<WithId<TaskDoc>[]>();
      return docs.map(toTask);
    },

    async countInColumn(projectId, columnId) {
      if (!validId(projectId) || !validId(columnId)) return 0;
      return TaskModel.countDocuments({ projectId, columnId });
    },

    async countInProject(projectId) {
      if (!validId(projectId)) return 0;
      return TaskModel.countDocuments({ projectId });
    },

    async update(projectId, taskId, changes) {
      if (!validId(projectId) || !validId(taskId)) return null;
      const doc = await TaskModel.findOneAndUpdate(
        { _id: taskId, projectId },
        { $set: changes },
        { new: true },
      ).lean<WithId<TaskDoc>>();
      return doc ? toTask(doc) : null;
    },

    async place(projectId, taskId, placement) {
      if (!validId(projectId) || !validId(taskId) || !validId(placement.columnId)) return null;
      const doc = await TaskModel.findOneAndUpdate(
        { _id: taskId, projectId },
        { $set: placement },
        { new: true },
      ).lean<WithId<TaskDoc>>();
      return doc ? toTask(doc) : null;
    },

    async setPositions(projectId, columnId, positions) {
      if (!validId(projectId) || !validId(columnId)) return;
      // One update per task (bulkWrite is not allowed on workspace-owned models, on purpose)
      await Promise.all(
        positions
          .filter(({ taskId }) => validId(taskId))
          .map(({ taskId, position }) =>
            TaskModel.updateOne({ _id: taskId, projectId, columnId }, { $set: { position } }),
          ),
      );
    },

    async delete(projectId, taskId) {
      if (!validId(projectId) || !validId(taskId)) return false;
      const result = await TaskModel.deleteOne({ _id: taskId, projectId });
      return result.deletedCount === 1;
    },

    async removeLabelFromAll(labelId) {
      if (!validId(labelId)) return;
      await TaskModel.updateMany({ labelIds: labelId }, { $pull: { labelIds: labelId } });
    },
  };
}
