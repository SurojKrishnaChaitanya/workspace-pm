import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { LabelModel } from './models.js';
import type { LabelDoc } from './models.js';
import { LabelNameTakenError } from './store.js';
import type { LabelRecord, LabelStore } from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toLabel(doc: WithId<LabelDoc>): LabelRecord {
  return {
    id: doc._id.toString(),
    tenantId: doc.tenantId.toString(),
    name: doc.name,
    color: doc.color,
    createdBy: doc.createdBy.toString(),
    createdAt: doc.createdAt,
  };
}

const keyOf = (name: string) => name.trim().toLowerCase();
const validId = (id: string) => mongoose.isValidObjectId(id);
const isDuplicateKeyError = (err: unknown) =>
  err instanceof Error && 'code' in err && err.code === 11000;

/** Creates the collection and builds its indexes (unique name per workspace). */
export async function initLabelModels(): Promise<void> {
  await LabelModel.init();
}

/** Every query is restricted to the current workspace by the tenant plugin on LabelModel. */
export function createMongoLabelStore(): LabelStore {
  return {
    async create({ name, color, createdBy }) {
      try {
        const doc = await LabelModel.create({ name, nameKey: keyOf(name), color, createdBy });
        return toLabel(doc.toObject() as WithId<LabelDoc>);
      } catch (err) {
        if (isDuplicateKeyError(err)) throw new LabelNameTakenError();
        throw err;
      }
    },

    async list() {
      const docs = await LabelModel.find({})
        .sort({ createdAt: 1, _id: 1 })
        .lean<WithId<LabelDoc>[]>();
      return docs.map(toLabel);
    },

    async count() {
      return LabelModel.countDocuments({});
    },

    async findById(id) {
      if (!validId(id)) return null;
      const doc = await LabelModel.findById(id).lean<WithId<LabelDoc>>();
      return doc ? toLabel(doc) : null;
    },

    async findByIds(ids) {
      const valid = ids.filter(validId);
      if (valid.length === 0) return [];
      const docs = await LabelModel.find({ _id: { $in: valid } }).lean<WithId<LabelDoc>[]>();
      return docs.map(toLabel);
    },

    async update(id, changes) {
      if (!validId(id)) return null;
      const set: Record<string, string> = {};
      if (changes.name !== undefined) {
        set.name = changes.name;
        set.nameKey = keyOf(changes.name);
      }
      if (changes.color !== undefined) set.color = changes.color;
      try {
        const doc = await LabelModel.findByIdAndUpdate(id, { $set: set }, { new: true }).lean<
          WithId<LabelDoc>
        >();
        return doc ? toLabel(doc) : null;
      } catch (err) {
        if (isDuplicateKeyError(err)) throw new LabelNameTakenError();
        throw err;
      }
    },

    async delete(id) {
      if (!validId(id)) return false;
      const result = await LabelModel.deleteOne({ _id: id });
      return result.deletedCount === 1;
    },
  };
}
