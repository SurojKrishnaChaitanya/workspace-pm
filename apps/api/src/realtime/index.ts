import type { RequestHandler, Router } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import type { WorkspaceService } from '../workspaces/workspace.service.js';
import type { RealtimeBus } from './bus.js';
import { createChangePublisher } from './publisher.js';
import { createStreamRouter } from './stream.js';
import type { StreamOptions } from './stream.js';

/** Everything the app needs for live updates, built from one bus. */
export interface Realtime {
  bus: RealtimeBus;
  /** Announces successful changes made through the workspace router */
  publishChanges: RequestHandler;
  /** GET /events */
  streamRouter: Router;
  /** Ends every open stream (for a clean shutdown) */
  closeStreams: () => void;
  openStreams: () => number;
}

export function createRealtime(deps: {
  bus: RealtimeBus;
  auth: Pick<AuthService, 'authenticate'>;
  workspaces: Pick<WorkspaceService, 'resolve'>;
  options?: Partial<StreamOptions>;
}): Realtime {
  const stream = createStreamRouter(deps);
  return {
    bus: deps.bus,
    publishChanges: createChangePublisher(deps.bus),
    streamRouter: stream.router,
    closeStreams: stream.closeAll,
    openStreams: stream.openCount,
  };
}
