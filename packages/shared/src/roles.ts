import { z } from 'zod';

/**
 * Workspace roles, from most to least powerful.
 * Roles live on the Membership (user + workspace), never on the User.
 */
export const ROLES = ['owner', 'admin', 'member', 'viewer'] as const;

export const roleSchema = z.enum(ROLES);

export type Role = z.infer<typeof roleSchema>;
