import { AsyncLocalStorage } from 'node:async_hooks';
import type { Role } from '@app/shared';

/** Requests run on behalf of a user inside one workspace. */
export interface TenantContext {
  kind: 'tenant';
  tenantId: string;
  userId: string;
  role: Role;
}

/** Background jobs and scripts that legitimately cross workspaces. See system.ts. */
export interface SystemContext {
  kind: 'system';
  reason: string;
}

export type RequestContext = TenantContext | SystemContext;

/**
 * Thrown when data access happens with no workspace in scope, or tries to step outside it.
 * It is always a bug in our code, never a client mistake, so it surfaces as a 500.
 */
export class TenantContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantContextError';
  }
}

// AsyncLocalStorage keeps one value per request, even across `await`s, and two requests
// running at the same moment can never see each other's value.
export const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `fn` (and everything it awaits) with the given workspace in scope. */
export function runWithTenant<T>(context: Omit<TenantContext, 'kind'>, fn: () => T): T {
  return storage.run({ kind: 'tenant', ...context }, fn);
}

export function getContext(): RequestContext | undefined {
  return storage.getStore();
}

/** The current workspace, or a loud failure if there is none (or if running as the system). */
export function requireTenant(): TenantContext {
  const context = storage.getStore();
  if (context?.kind !== 'tenant') {
    throw new TenantContextError('This code needs a workspace, but none is in scope');
  }
  return context;
}
