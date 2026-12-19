import { TenantContextError, storage } from './context.js';

/**
 * THE ESCAPE HATCH. Runs `fn` with tenant isolation switched off, so queries can see
 * every workspace. It exists for work that really does cross workspaces: nightly clean-up,
 * billing syncs, one-off admin scripts.
 *
 * Normal request code must never call this. A lint rule only lets `src/jobs`, `src/scripts`
 * and tests import this file, so any other use fails the build and is easy to spot in review.
 *
 * `reason` is required so every use says why it is needed.
 */
export function runAsSystem<T>(reason: string, fn: () => T): T {
  if (reason.trim() === '') {
    throw new TenantContextError('runAsSystem needs a reason');
  }
  return storage.run({ kind: 'system', reason }, fn);
}
