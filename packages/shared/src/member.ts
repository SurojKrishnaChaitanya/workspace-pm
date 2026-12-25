import { z } from 'zod';
import { invitableRoleSchema } from './invitation.js';
import type { Role } from './roles.js';
import { createWorkspaceSchema } from './workspace.js';

/** Changing someone's role. Nobody can be made an owner: a workspace has the one who created it. */
export const updateMemberRoleSchema = z.object({ role: invitableRoleSchema });
export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;

/** Same name rules as when a workspace is created. */
export const renameWorkspaceSchema = createWorkspaceSchema;
export type RenameWorkspaceInput = z.infer<typeof renameWorkspaceSchema>;

/** A person in a workspace, as the other members see them. */
export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

export interface MemberListResponse {
  members: Member[];
}

export interface MemberResponse {
  member: Member;
}
