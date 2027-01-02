import type { Plan, Role } from '@app/shared';
import type { Response } from 'express';
import { getResolvedWorkspace } from '../tenancy/resolve-tenant.js';

/** Who is acting, and where: taken from the resolved workspace, never from the request body. */
export interface Actor {
  userId: string;
  role: Role;
  /** `plan` missing (old test fixtures) counts as the Free plan */
  workspace: { id: string; name: string; plan?: Plan };
}

/** The user from the login plus the role from their membership in the current workspace. */
export function actorOf(userId: string, res: Response): Actor {
  const { workspace, role } = getResolvedWorkspace(res);
  return {
    userId,
    role,
    workspace: { id: workspace.id, name: workspace.name, plan: workspace.plan },
  };
}
