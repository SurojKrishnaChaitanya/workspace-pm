import type { Plan, Role } from '@app/shared';

/**
 * The workspace data the app needs, behind a small interface (same idea as the auth store):
 * MongoDB in production (mongo-store.ts), memory in tests, with a shared contract test.
 */

export interface WorkspaceRecord {
  id: string;
  name: string;
  slug: string;
  ownerId: string;
  plan: Plan;
  createdAt: Date;
}

export interface MembershipRecord {
  id: string;
  tenantId: string;
  userId: string;
  role: Role;
  joinedAt: Date;
}

export interface WorkspaceWithMembership {
  workspace: WorkspaceRecord;
  membership: MembershipRecord;
}

export class SlugTakenError extends Error {
  constructor() {
    super('Workspace address is already taken');
    this.name = 'SlugTakenError';
  }
}

export interface WorkspaceStore {
  /**
   * Creates the workspace AND its owner membership as one all-or-nothing step: there is never
   * a workspace without an owner. Throws SlugTakenError if the slug exists.
   */
  createWithOwner(input: {
    name: string;
    slug: string;
    ownerId: string;
  }): Promise<WorkspaceWithMembership>;

  findBySlug(slug: string): Promise<WorkspaceRecord | null>;

  findMembership(tenantId: string, userId: string): Promise<MembershipRecord | null>;

  /** Every workspace the user belongs to, with their membership in it. */
  listForUser(userId: string): Promise<WorkspaceWithMembership[]>;
}
