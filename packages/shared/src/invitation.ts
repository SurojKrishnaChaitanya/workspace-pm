import { z } from 'zod';
import { emailSchema } from './auth.js';
import type { Role } from './roles.js';

/** You cannot invite someone as an owner: a workspace has the one who created it. */
export const INVITABLE_ROLES = ['admin', 'member', 'viewer'] as const;
export const invitableRoleSchema = z.enum(INVITABLE_ROLES);
export type InvitableRole = z.infer<typeof invitableRoleSchema>;

export const createInvitationSchema = z.object({
  email: emailSchema,
  role: invitableRoleSchema.default('member'),
});
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

// Emailed tokens are 43 characters; allow some slack, reject obvious junk
export const acceptInvitationSchema = z.object({ token: z.string().min(20).max(200) });
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;

/** An invitation as the client sees it. The secret token is never part of it. */
export interface Invitation {
  id: string;
  email: string;
  role: Role;
  createdAt: string;
  expiresAt: string;
}

export interface InvitationResponse {
  invitation: Invitation;
}

export interface InvitationListResponse {
  invitations: Invitation[];
}
