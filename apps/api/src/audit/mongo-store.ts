import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import type { AuditAction, AuditTargetType, Role } from '@app/shared';
import { AuditEventModel } from './models.js';
import type { AuditEventDoc } from './models.js';
import type { AuditStore } from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toEvent(doc: WithId<AuditEventDoc>) {
  return {
    id: doc._id.toString(),
    action: doc.action as AuditAction,
    actorId: doc.actorId.toString(),
    actorRole: doc.actorRole as Role,
    target: {
      type: doc.targetType as AuditTargetType,
      id: doc.targetId,
      label: doc.targetLabel ?? null,
    },
    details: doc.details ?? {},
    createdAt: doc.createdAt.toISOString(),
  };
}

const validId = (id: string) => mongoose.isValidObjectId(id);

export async function initAuditModels(): Promise<void> {
  await AuditEventModel.init();
}

/** Every query is restricted to the current workspace by the tenant plugin on AuditEventModel. */
export function createMongoAuditStore(): AuditStore {
  return {
    async append(event) {
      const doc = await AuditEventModel.create({
        action: event.action,
        actorId: event.actorId,
        actorRole: event.actorRole,
        targetType: event.target.type,
        targetId: event.target.id,
        targetLabel: event.target.label,
        details: event.details,
      });
      return toEvent(doc.toObject() as WithId<AuditEventDoc>);
    },

    async list({ limit, cursor, action, actorId }) {
      const empty = { events: [], nextCursor: null };
      if ((cursor && !validId(cursor)) || (actorId && !validId(actorId))) return empty;

      const docs = await AuditEventModel.find({
        ...(cursor ? { _id: { $lt: cursor } } : {}),
        ...(action ? { action } : {}),
        ...(actorId ? { actorId } : {}),
      })
        .sort({ _id: -1 })
        .limit(limit + 1) // one extra tells us whether there is another page
        .lean<WithId<AuditEventDoc>[]>();

      const page = docs.slice(0, limit).map(toEvent);
      return { events: page, nextCursor: docs.length > limit ? (page.at(-1)?.id ?? null) : null };
    },
  };
}
