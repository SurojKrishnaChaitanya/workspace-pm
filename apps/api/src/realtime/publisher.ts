import type { RealtimeChange } from '@app/shared';
import type { RequestHandler } from 'express';
import { getResolvedWorkspace } from '../tenancy/resolve-tenant.js';
import type { RealtimeBus } from './bus.js';

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * What a successful change to this address means, from the address alone. `path` is relative to
 * /api/w/:slug, e.g. "/projects/p1/tasks/t1/comments/c1". Doing it here, in one place, means a
 * new route is announced live without anyone remembering to; and one that this does not know
 * becomes "refresh everything", which is always safe.
 */
export function describeChange(method: string, path: string): RealtimeChange | null {
  if (READ_ONLY.has(method.toUpperCase())) return null;
  const [first, second, third, fourth, fifth] = path.split('/').filter(Boolean);

  switch (first) {
    case undefined:
      return { resource: 'workspace' };
    case 'members':
      return {
        resource: 'members',
        ...(second ? { userId: second } : {}),
        ...(method.toUpperCase() === 'DELETE' && second ? { removed: true } : {}),
      };
    case 'invitations':
      return { resource: 'invitations' };
    case 'labels':
      return { resource: 'labels' };
    case 'projects': {
      if (!second) return { resource: 'projects' };
      if (third !== 'tasks') return { resource: 'projects', projectId: second };
      // /projects/p/tasks/t/comments/... is about comments; anything else under tasks is a task
      if (fourth && fifth === 'comments') {
        return { resource: 'comments', projectId: second, taskId: fourth };
      }
      return { resource: 'tasks', projectId: second, ...(fourth ? { taskId: fourth } : {}) };
    }
    case 'audit':
      return null;
    // Opening a payment page changes nothing here; the provider's webhook announces the new plan
    case 'billing':
      return null;
    default:
      return { resource: 'all' };
  }
}

/**
 * Mount inside the workspace router, after the workspace is resolved. When a request that
 * changes something has finished successfully, tells everyone watching the workspace.
 * It runs after the response is sent, so it can never slow down or break a request.
 */
export function createChangePublisher(bus: Pick<RealtimeBus, 'publish'>): RequestHandler {
  return (req, res, next) => {
    const { method, path } = req;
    res.on('finish', () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return;
      try {
        const change = describeChange(method, path);
        if (change) bus.publish(getResolvedWorkspace(res).workspace.id, change);
      } catch {
        // Live updates are a convenience; never let them cause an error
      }
    });
    next();
  };
}
