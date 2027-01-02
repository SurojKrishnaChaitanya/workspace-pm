import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { MembershipModel, TenantModel } from './models.js';
import type { MembershipDoc, TenantDoc } from './models.js';
import { SlugTakenError } from './store.js';
import type {
  MembershipRecord,
  WorkspaceRecord,
  WorkspaceStore,
  WorkspaceWithMembership,
} from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toWorkspace(doc: WithId<TenantDoc>): WorkspaceRecord {
  return {
    id: doc._id.toString(),
    name: doc.name,
    slug: doc.slug,
    ownerId: doc.ownerId.toString(),
    plan: doc.plan,
    createdAt: doc.createdAt,
  };
}

function toMembership(doc: WithId<MembershipDoc>): MembershipRecord {
  return {
    id: doc._id.toString(),
    tenantId: doc.tenantId.toString(),
    userId: doc.userId.toString(),
    role: doc.role,
    joinedAt: doc.joinedAt,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 11000;
}

/** Creates the collections and builds their indexes (unique slug, unique membership). */
export async function initWorkspaceModels(): Promise<void> {
  await Promise.all([TenantModel.init(), MembershipModel.init()]);
}

export function createMongoWorkspaceStore(): WorkspaceStore {
  return {
    async createWithOwner({ name, slug, ownerId }) {
      const session = await mongoose.startSession();
      try {
        let result: WorkspaceWithMembership | undefined;

        // A transaction: if either insert fails, neither is kept (needs a replica set; Atlas is one)
        await session.withTransaction(async () => {
          const [tenant] = await TenantModel.create([{ name, slug, ownerId }], { session });
          if (!tenant) throw new Error('Workspace was not created');

          const [membership] = await MembershipModel.create(
            [{ tenantId: tenant._id, userId: ownerId, role: 'owner' }],
            { session },
          );
          if (!membership) throw new Error('Membership was not created');

          result = {
            workspace: toWorkspace(tenant.toObject() as WithId<TenantDoc>),
            membership: toMembership(membership.toObject() as WithId<MembershipDoc>),
          };
        });

        if (!result) throw new Error('Workspace transaction did not complete');
        return result;
      } catch (err) {
        // The unique index on slug is the real guard against two people claiming one address
        if (isDuplicateKeyError(err)) throw new SlugTakenError();
        throw err;
      } finally {
        await session.endSession();
      }
    },

    async findBySlug(slug) {
      const doc = await TenantModel.findOne({ slug }).lean<WithId<TenantDoc>>();
      return doc ? toWorkspace(doc) : null;
    },

    async findMembership(tenantId, userId) {
      // Ids can come from a URL or request body: text that is not an id matches nothing
      if (!mongoose.isValidObjectId(tenantId) || !mongoose.isValidObjectId(userId)) return null;
      const doc = await MembershipModel.findOne({ tenantId, userId }).lean<WithId<MembershipDoc>>();
      return doc ? toMembership(doc) : null;
    },

    async listMembers(tenantId) {
      const docs = await MembershipModel.find({ tenantId })
        .sort({ joinedAt: 1 })
        .lean<WithId<MembershipDoc>[]>();
      return docs.map(toMembership);
    },

    async updateMemberRole({ tenantId, userId, from, to }) {
      if ((from as string) === 'owner' || (to as string) === 'owner') return false;
      // The role in the filter is what makes this safe: it only matches while nothing changed
      const result = await MembershipModel.updateOne(
        { tenantId, userId, role: from },
        { role: to },
      );
      return result.modifiedCount === 1;
    },

    async removeMember({ tenantId, userId, expectedRole }) {
      if ((expectedRole as string) === 'owner') return false;
      const result = await MembershipModel.deleteOne({ tenantId, userId, role: expectedRole });
      return result.deletedCount === 1;
    },

    async rename(tenantId, name) {
      if (!mongoose.isValidObjectId(tenantId)) return null;
      const doc = await TenantModel.findByIdAndUpdate(tenantId, { name }, { new: true }).lean<
        WithId<TenantDoc>
      >();
      return doc ? toWorkspace(doc) : null;
    },

    async findById(tenantId) {
      if (!mongoose.isValidObjectId(tenantId)) return null;
      const doc = await TenantModel.findById(tenantId).lean<WithId<TenantDoc>>();
      return doc ? toWorkspace(doc) : null;
    },

    async setPlan(tenantId, plan) {
      if (!mongoose.isValidObjectId(tenantId)) return null;
      const doc = await TenantModel.findByIdAndUpdate(tenantId, { plan }, { new: true }).lean<
        WithId<TenantDoc>
      >();
      return doc ? toWorkspace(doc) : null;
    },

    async listForUser(userId) {
      const memberships = await MembershipModel.find({ userId })
        .sort({ joinedAt: 1 })
        .lean<WithId<MembershipDoc>[]>();
      if (memberships.length === 0) return [];

      const tenants = await TenantModel.find({
        _id: { $in: memberships.map((m) => m.tenantId) },
      }).lean<WithId<TenantDoc>[]>();
      const byId = new Map(tenants.map((t) => [t._id.toString(), t]));

      return memberships.flatMap((membership) => {
        const tenant = byId.get(membership.tenantId.toString());
        return tenant
          ? [{ workspace: toWorkspace(tenant), membership: toMembership(membership) }]
          : [];
      });
    },
  };
}
