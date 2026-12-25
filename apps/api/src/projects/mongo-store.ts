import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { ProjectModel } from './models.js';
import type { ProjectDoc } from './models.js';
import { ColumnNotEmptyError, KeyTakenError, REMOVAL_MARK_TTL_MS } from './store.js';
import type { ProjectRecord, ProjectStore } from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toProject(doc: WithId<ProjectDoc>): ProjectRecord {
  return {
    id: doc._id.toString(),
    tenantId: doc.tenantId.toString(),
    key: doc.key,
    name: doc.name,
    description: doc.description,
    columns: doc.columns.map((c) => ({ id: c._id.toString(), name: c.name })),
    columnsRev: doc.columnsRev,
    taskCounter: doc.taskCounter ?? 0,
    archivedAt: doc.archivedAt ?? null,
    createdBy: doc.createdBy.toString(),
    createdAt: doc.createdAt,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 11000;
}

const validId = (id: string) => mongoose.isValidObjectId(id);

/** A removal mark older than this is a leftover of a crash and is ignored. */
const markCutoff = () => new Date(Date.now() - REMOVAL_MARK_TTL_MS);

/** Filter: this column is not being removed (or the mark is stale). */
const notBeingRemoved = (columnId: string) => ({
  $or: [{ removingColumnId: { $ne: columnId } }, { removingSince: { $lt: markCutoff() } }],
});

/** Creates the collection and builds its indexes (unique key per workspace). */
export async function initProjectModels(): Promise<void> {
  await ProjectModel.init();
}

/**
 * Every query below is restricted to the current workspace by the tenant plugin on
 * ProjectModel, so none of them mention it.
 */
export function createMongoProjectStore(): ProjectStore {
  const edit = async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
    const doc = await ProjectModel.findOneAndUpdate(filter, update, { new: true }).lean<
      WithId<ProjectDoc>
    >();
    return doc ? toProject(doc) : null;
  };

  return {
    async create({ key, name, description, columns, createdBy }) {
      try {
        const doc = await ProjectModel.create({
          key,
          name,
          description,
          columns: columns.map((column) => ({ name: column })),
          createdBy,
        });
        return toProject(doc.toObject() as WithId<ProjectDoc>);
      } catch (err) {
        if (isDuplicateKeyError(err)) throw new KeyTakenError();
        throw err;
      }
    },

    async list({ archived }) {
      const docs = await ProjectModel.find({ archivedAt: archived ? { $ne: null } : null })
        .sort({ createdAt: 1, _id: 1 })
        .lean<WithId<ProjectDoc>[]>();
      return docs.map(toProject);
    },

    async findById(id) {
      if (!validId(id)) return null;
      const doc = await ProjectModel.findById(id).lean<WithId<ProjectDoc>>();
      return doc ? toProject(doc) : null;
    },

    async update(id, changes) {
      if (!validId(id)) return null;
      return edit({ _id: id, archivedAt: null }, { $set: changes });
    },

    async setArchived(id, at) {
      if (!validId(id)) return null;
      return edit({ _id: id }, { $set: { archivedAt: at } });
    },

    async nextTaskNumber(id, columnId) {
      if (!validId(id) || !validId(columnId)) return null;
      // $inc is atomic on the server: concurrent callers each get their own number. The filter
      // also makes it refuse a column that is gone or is being removed at this very moment.
      const updated = await edit(
        { _id: id, archivedAt: null, 'columns._id': columnId, ...notBeingRemoved(columnId) },
        { $inc: { taskCounter: 1 } },
      );
      return updated ? updated.taskCounter : null;
    },

    async columnAccepts(id, columnId) {
      if (!validId(id) || !validId(columnId)) return false;
      const found = await ProjectModel.findOne({
        _id: id,
        'columns._id': columnId,
        ...notBeingRemoved(columnId),
      })
        .select('_id')
        .lean();
      return found !== null;
    },

    async addColumn(id, name, expectedRev) {
      if (!validId(id)) return null;
      return edit(
        { _id: id, archivedAt: null, columnsRev: expectedRev },
        { $push: { columns: { name } }, $inc: { columnsRev: 1 } },
      );
    },

    async renameColumn(id, columnId, name, expectedRev) {
      if (!validId(id) || !validId(columnId)) return null;
      return edit(
        { _id: id, archivedAt: null, 'columns._id': columnId, columnsRev: expectedRev },
        { $set: { 'columns.$.name': name }, $inc: { columnsRev: 1 } },
      );
    },

    async removeColumn(id, columnId, isEmpty = async () => true) {
      if (!validId(id) || !validId(columnId)) return null;

      // 1. Mark the column. From now on no task number is handed out for it. Only one removal
      //    at a time per project (a stale mark does not count). 'columns.1' existing means
      //    there are at least two columns, so the last one can never go.
      const marked = await edit(
        {
          _id: id,
          archivedAt: null,
          'columns._id': columnId,
          'columns.1': { $exists: true },
          $or: [{ removingColumnId: null }, { removingSince: { $lt: markCutoff() } }],
        },
        { $set: { removingColumnId: columnId, removingSince: new Date() } },
      );
      if (!marked) return null;

      const release = () =>
        edit(
          { _id: id, removingColumnId: columnId },
          { $set: { removingColumnId: null, removingSince: null } },
        );

      // 2. Look for tasks only now: one written before the mark is seen here, and one being
      //    written right now takes itself back out when it sees the mark (see columnAccepts)
      let empty: boolean;
      try {
        empty = await isEmpty();
      } catch (err) {
        await release();
        throw err;
      }
      if (!empty) {
        await release();
        throw new ColumnNotEmptyError();
      }

      // 3. Remove it, and clear the mark in the same step
      return edit(
        { _id: id, removingColumnId: columnId },
        {
          $pull: { columns: { _id: columnId } },
          $set: { removingColumnId: null, removingSince: null },
          $inc: { columnsRev: 1 },
        },
      );
    },

    async reorderColumns(id, columnIds, expectedRev) {
      if (!validId(id)) return null;
      const current = await this.findById(id);
      if (!current || current.archivedAt || current.columnsRev !== expectedRev) return null;

      const byId = new Map(current.columns.map((c) => [c.id, c]));
      const reordered = columnIds.map((columnId) => byId.get(columnId));
      if (
        new Set(columnIds).size !== columnIds.length || // a repeated id would duplicate a column
        reordered.length !== current.columns.length ||
        reordered.some((column) => column === undefined)
      ) {
        return null;
      }

      // The revision in the filter is what makes this safe: if someone added, removed or
      // reordered columns since we read, nothing matches and nothing is overwritten
      return edit(
        { _id: id, archivedAt: null, columnsRev: expectedRev },
        {
          $set: { columns: reordered.map((c) => ({ _id: c?.id, name: c?.name })) },
          $inc: { columnsRev: 1 },
        },
      );
    },
  };
}
