import type { Role } from '@app/shared';
import type { RequestHandler } from 'express';
import { ForbiddenError } from '../lib/errors.js';
import { getResolvedWorkspace } from './resolve-tenant.js';

/**
 * Allows the request only if the user's role in THIS workspace is one of `allowed`.
 * Run it after `createResolveTenant`. This is the simple guard used so far; the full
 * permission table ("can role X do action Y") arrives with the Phase 2 features.
 */
export function requireRole(...allowed: Role[]): RequestHandler {
  return (_req, res, next) => {
    if (!allowed.includes(getResolvedWorkspace(res).role)) throw new ForbiddenError();
    next();
  };
}
