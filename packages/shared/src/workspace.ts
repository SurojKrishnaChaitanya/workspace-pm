import { z } from 'zod';
import type { Plan } from './plans.js';
import type { Role } from './roles.js';

export const WORKSPACE_NAME_MIN_LENGTH = 2;
export const WORKSPACE_NAME_MAX_LENGTH = 60;

export const createWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(WORKSPACE_NAME_MIN_LENGTH, `Name must be at least ${WORKSPACE_NAME_MIN_LENGTH} characters`)
    .max(WORKSPACE_NAME_MAX_LENGTH, `Name must be at most ${WORKSPACE_NAME_MAX_LENGTH} characters`),
});

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;

/** A workspace (called a "tenant" in the code). The slug is its address: /w/<slug>. */
export interface Workspace {
  id: string;
  name: string;
  slug: string;
  plan: Plan;
}

/** A workspace together with the role the current user has in it. */
export interface WorkspaceMembership {
  workspace: Workspace;
  role: Role;
}

export interface WorkspaceListResponse {
  workspaces: WorkspaceMembership[];
}
