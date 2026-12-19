import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import { InvitationModel } from './invitation-models.js';
import type { InvitationDoc } from './invitation-models.js';
import { AlreadyMemberError, InvitationUnavailableError } from './invitation-store.js';
import type { InvitationRecord, InvitationStore } from './invitation-store.js';
import { MembershipModel } from './models.js';
import type { MembershipDoc } from './models.js';
import type { MembershipRecord } from './store.js';

type WithId<T> = T & { _id: Types.ObjectId };

function toRecord(doc: WithId<InvitationDoc>): InvitationRecord {
  return {
    id: doc._id.toString(),
    tenantId: doc.tenantId.toString(),
    email: doc.email,
    role: doc.role,
    tokenHash: doc.tokenHash,
    invitedBy: doc.invitedBy.toString(),
    createdAt: doc.createdAt,
    expiresAt: doc.expiresAt,
    acceptedAt: doc.acceptedAt ?? null,
    revokedAt: doc.revokedAt ?? null,
  };
}

const isValidId = (id: string) => mongoose.isValidObjectId(id);

function isDuplicateKeyError(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 11000;
}

/** "Still usable" as a MongoDB filter. (null matches both a missing field and an explicit null.) */
const pendingFilter = (now: Date) => ({
  acceptedAt: null,
  revokedAt: null,
  expiresAt: { $gt: now },
});

export async function initInvitationModels(): Promise<void> {
  await InvitationModel.init();
}

export function createMongoInvitationStore(): InvitationStore {
  return {
    async create(input) {
      const doc = await InvitationModel.create(input);
      return toRecord(doc.toObject() as WithId<InvitationDoc>);
    },

    async findById(tenantId, id) {
      if (!isValidId(id)) return null;
      const doc = await InvitationModel.findOne({ _id: id, tenantId }).lean<
        WithId<InvitationDoc>
      >();
      return doc ? toRecord(doc) : null;
    },

    async findByTokenHash(tokenHash) {
      const doc = await InvitationModel.findOne({ tokenHash }).lean<WithId<InvitationDoc>>();
      return doc ? toRecord(doc) : null;
    },

    async listPending(tenantId, now) {
      const docs = await InvitationModel.find({ tenantId, ...pendingFilter(now) })
        .sort({ createdAt: 1 })
        .lean<WithId<InvitationDoc>[]>();
      return docs.map(toRecord);
    },

    async revoke(tenantId, id, now) {
      if (!isValidId(id)) return false;
      const result = await InvitationModel.updateOne(
        { _id: id, tenantId, ...pendingFilter(now) },
        { revokedAt: now },
      );
      return result.modifiedCount === 1;
    },

    async revokePendingForEmail(tenantId, email, now) {
      await InvitationModel.updateMany(
        { tenantId, email, ...pendingFilter(now) },
        { revokedAt: now },
      );
    },

    async accept(invitationId, userId, now) {
      if (!isValidId(invitationId)) throw new InvitationUnavailableError();

      const session = await mongoose.startSession();
      try {
        let result: MembershipRecord | undefined;

        await session.withTransaction(async () => {
          // The condition and the update happen in one step, so two people clicking at the same
          // moment cannot both use the invitation
          const invitation = await InvitationModel.findOneAndUpdate(
            { _id: invitationId, ...pendingFilter(now) },
            { acceptedAt: now },
            { session, new: true },
          ).lean<WithId<InvitationDoc>>();
          if (!invitation) throw new InvitationUnavailableError();

          const [membership] = await MembershipModel.create(
            [{ tenantId: invitation.tenantId, userId, role: invitation.role, joinedAt: now }],
            { session },
          );
          if (!membership) throw new Error('Membership was not created');

          const doc = membership.toObject() as WithId<MembershipDoc>;
          result = {
            id: doc._id.toString(),
            tenantId: doc.tenantId.toString(),
            userId: doc.userId.toString(),
            role: doc.role,
            joinedAt: doc.joinedAt,
          };
        });

        if (!result) throw new Error('Invitation transaction did not complete');
        return result;
      } catch (err) {
        // Thrown inside the transaction, so everything above was rolled back
        if (isDuplicateKeyError(err)) throw new AlreadyMemberError();
        throw err;
      } finally {
        await session.endSession();
      }
    },
  };
}
