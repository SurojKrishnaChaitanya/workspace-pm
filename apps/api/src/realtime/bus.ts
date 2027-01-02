import type { RealtimeChange } from '@app/shared';

export type ChangeListener = (change: RealtimeChange) => void;

/**
 * Carries "something changed" messages to everyone watching a workspace. Fire and forget: a
 * message that is lost (a dropped connection, Redis down) is not retried, because the browser
 * refreshes everything whenever its connection comes back.
 */
export interface RealtimeBus {
  publish(workspaceId: string, change: RealtimeChange): void;
  /** Returns the function that stops listening */
  subscribe(workspaceId: string, listener: ChangeListener): () => void;
  close(): Promise<void>;
}

/** Delivers within this one server process. Enough for a single server, and the base of the Redis bus. */
export function createMemoryBus(): RealtimeBus {
  const listeners = new Map<string, Set<ChangeListener>>();

  return {
    publish(workspaceId, change) {
      // Copy first: a listener may unsubscribe while we are going through them
      for (const listener of [...(listeners.get(workspaceId) ?? [])]) {
        try {
          listener(change);
        } catch {
          // One broken listener must not stop the others from hearing about the change
        }
      }
    },

    subscribe(workspaceId, listener) {
      let set = listeners.get(workspaceId);
      if (!set) {
        set = new Set();
        listeners.set(workspaceId, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0 && listeners.get(workspaceId) === set) listeners.delete(workspaceId);
      };
    },

    close() {
      listeners.clear();
      return Promise.resolve();
    },
  };
}
