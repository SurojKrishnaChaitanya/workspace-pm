import type { InvitableRole } from '@app/shared';
import type { MembershipRecord } from './store.js';

export interface InvitationRecord {
  id: string;
  tenantId: string;
  /** Lower-case */
  email: string;
  role: InvitableRole;
  /** SHA-256 of the emailed token. The token itself is never stored. */
  tokenHash: string;
  invitedBy: string;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

/** The invitation cannot be used: unknown, already used, revoked or expired. */
export class InvitationUnavailableError extends Error {
  constructor() {
    super('Invitation is not available');
    this.name = 'InvitationUnavailableError';
  }
}

export class AlreadyMemberError extends Error {
  constructor() {
    super('User is already a member of this workspace');
    this.name = 'AlreadyMemberError';
  }
}

/**
 * Invitations behind an interface, like the other stores. Every method that works inside one
 * workspace takes the tenantId explicitly, so an id from another workspace simply is not found.
 * The one deliberate exception is findByTokenHash: whoever holds the secret link is not yet a
 * member, so the lookup cannot be limited to a workspace.
 */
export interface InvitationStore {
  create(input: {
    tenantId: string;
    email: string;
    role: InvitableRole;
    tokenHash: string;
    invitedBy: string;
    expiresAt: Date;
  }): Promise<InvitationRecord>;

  findById(tenantId: string, id: string): Promise<InvitationRecord | null>;

  findByTokenHash(tokenHash: string): Promise<InvitationRecord | null>;

  /** Not accepted, not revoked and not expired, oldest first */
  listPending(tenantId: string, now: Date): Promise<InvitationRecord[]>;

  /** Returns false if it was not pending (so nothing changed) */
  revoke(tenantId: string, id: string, now: Date): Promise<boolean>;

  /** Revokes every pending invitation for this email in this workspace */
  revokePendingForEmail(tenantId: string, email: string, now: Date): Promise<void>;

  /**
   * Marks the invitation used AND adds the membership as one all-or-nothing step, so an
   * invitation can never be spent without the person getting in, or the reverse.
   * Throws InvitationUnavailableError or AlreadyMemberError (in which case nothing changed).
   */
  accept(invitationId: string, userId: string, now: Date): Promise<MembershipRecord>;
}
