import type { WorkspaceMembership } from '@app/shared';
import type { RequestHandler, Response } from 'express';
import { getAuth } from '../auth/authenticate.js';
import { NotFoundError } from '../lib/errors.js';
import type { WorkspaceService } from '../workspaces/workspace.service.js';
import { runWithTenant } from './context.js';

/**
 * Turns "/w/:slug/..." into a workspace in scope. Run it after `authenticate`.
 *
 *  1. The user comes from the verified login, never from anything the client claims.
 *  2. The membership lookup decides whether they may be here at all.
 *  3. No workspace, or no membership: 404, the same answer for both, so nobody can use the
 *     response to find out which workspaces exist.
 *  4. Otherwise the rest of the request runs inside the workspace, and the tenant plugin
 *     restricts every database operation to it.
 */
export function createResolveTenant(service: Pick<WorkspaceService, 'resolve'>): RequestHandler {
  return async (req, res, next) => {
    const { userId } = getAuth(req);
    const slug: unknown = req.params.slug;

    const resolved = typeof slug === 'string' ? await service.resolve(userId, slug) : null;
    if (!resolved) throw new NotFoundError('Workspace not found');

    res.locals.workspace = resolved;
    runWithTenant({ tenantId: resolved.workspace.id, userId, role: resolved.role }, () => next());
  };
}

/** The workspace (and the user's role in it) found by `createResolveTenant`. */
export function getResolvedWorkspace(res: Response): WorkspaceMembership {
  const resolved = res.locals.workspace as WorkspaceMembership | undefined;
  if (!resolved) throw new Error('getResolvedWorkspace used before createResolveTenant ran');
  return resolved;
}
