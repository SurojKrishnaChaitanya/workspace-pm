import type { Request, RequestHandler } from 'express';
import { ForbiddenError, UnauthenticatedError } from '../lib/errors.js';
import type { AuthService } from './auth.service.js';
import { ACCESS_COOKIE } from './constants.js';

/** Who is making the request. More fields (current workspace, role) arrive in Step 5. */
export interface AuthContext {
  userId: string;
}

/** Requires a valid access-token cookie and puts the user on `req.auth`. */
export function createAuthenticate(service: Pick<AuthService, 'authenticate'>): RequestHandler {
  return async (req, _res, next) => {
    const token: unknown = req.cookies?.[ACCESS_COOKIE];
    if (typeof token !== 'string' || token === '') throw new UnauthenticatedError();

    req.auth = await service.authenticate(token);
    next();
  };
}

/** For handlers that run after `authenticate`: returns the user, or fails loudly if it did not run. */
export function getAuth(req: Request): AuthContext {
  if (!req.auth) throw new UnauthenticatedError();
  return req.auth;
}

/** Use after `authenticate` on actions that need a confirmed email, such as creating a workspace. */
export function createRequireVerifiedEmail(service: Pick<AuthService, 'getUser'>): RequestHandler {
  return async (req, _res, next) => {
    const user = await service.getUser(getAuth(req).userId);
    if (!user) throw new UnauthenticatedError();
    if (!user.emailVerified) throw new ForbiddenError('Verify your email address to continue');
    next();
  };
}
