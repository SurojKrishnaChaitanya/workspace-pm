import type { RealtimeChange } from '@app/shared';
import { useEffect, useRef, useState } from 'react';
import { subscribeLive } from './live-updates';

/** Several changes in a burst (a person dragging cards) cause one refresh, not many. */
export const REFRESH_DELAY_MS = 200;

/**
 * A number that goes up when something this page shows has changed (or when the connection came
 * back after a gap). Put it in the dependencies of the effect that loads the data, and the page
 * refreshes itself. `matches` says which changes concern this page.
 */
export function useLiveVersion(slug: string, matches: (change: RealtimeChange) => boolean): number {
  const [version, setVersion] = useState(0);
  const latest = useRef(matches);
  useEffect(() => {
    latest.current = matches;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = subscribeLive(slug, (event) => {
      if (event.kind === 'gone') return;
      if (event.kind === 'change' && !latest.current(event.change)) return;
      clearTimeout(timer);
      timer = setTimeout(() => setVersion((n) => n + 1), REFRESH_DELAY_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [slug]);

  return version;
}

/** Calls `onGone` when the person is no longer a member of the workspace. */
export function useLiveGone(slug: string, onGone: () => void): void {
  const latest = useRef(onGone);
  useEffect(() => {
    latest.current = onGone;
  });
  useEffect(
    () =>
      subscribeLive(slug, (event) => {
        if (event.kind === 'gone') latest.current();
      }),
    [slug],
  );
}
