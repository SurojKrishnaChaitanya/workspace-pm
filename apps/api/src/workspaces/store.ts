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

  /** Everyone in the workspace, oldest member first. */
  listMembers(tenantId: string): Promise<MembershipRecord[]>;

  /** Changes a role only if the person STILL has the role the caller saw. Never touches an owner. */
  updateMemberRole(input: {
    tenantId: string;
    userId: string;
    from: Exclude<Role, 'owner'>;
    to: Exclude<Role, 'owner'>;
  }): Promise<boolean>;

  /** Removes a member only if they still have the role the caller saw. Never removes an owner. */
  removeMember(input: {
    tenantId: string;
    userId: string;
    expectedRole: Exclude<Role, 'owner'>;
  }): Promise<boolean>;

  rename(tenantId: string, name: string): Promise<WorkspaceRecord | null>;
}
