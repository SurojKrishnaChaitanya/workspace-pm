import { can, dependsOnOwnership } from '@app/shared';
import type { Action, Role } from '@app/shared';
import type { RequestHandler, Response } from 'express';
import { ForbiddenError } from '../lib/errors.js';
import { getResolvedWorkspace } from './resolve-tenant.js';

/**
 * Allows the request only if the user's role may perform `action` in THIS workspace.
 * Run it after `createResolveTenant`.
 *
 * Actions that depend on who owns the record ("delete own task") cannot be decided before the
 * record is loaded, so a middleware cannot answer them. Asking for one here throws when the
 * route is built, so the mistake shows up at startup and not as a silent hole.
 * For those, load the record and call `authorize`.
 */
export function requirePermission(action: Action): RequestHandler {
  if (dependsOnOwnership(action)) {
    throw new Error(
      `requirePermission cannot guard "${action}": it depends on who owns the record`,
    );
  }
  return (_req, res, next) => {
    authorize(res, action);
    next();
  };
}

/** For handlers that know the record: pass `own` = whether the user created it. */
export function authorize(res: Response, action: Action, options: { own?: boolean } = {}): Role {
  const { role } = getResolvedWorkspace(res);
  if (!can(role, action, options)) throw new ForbiddenError();
  return role;
}
