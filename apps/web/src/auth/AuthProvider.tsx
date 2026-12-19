import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, setSessionExpiredHandler } from '../api/client';
import { authApi } from '../api/endpoints';
import { AuthContext } from './useAuth';
import type { AuthContextValue, AuthState } from './useAuth';

const ANONYMOUS: AuthState = { status: 'anonymous', user: null };

/**
 * Asks the server who is logged in. Returns null when it could not find out (network trouble):
 * that is not the same as "nobody is logged in", so the caller keeps whatever it showed before.
 */
async function fetchState(): Promise<AuthState | null> {
  try {
    const { user } = await authApi.me();
    return { status: 'authenticated', user };
  } catch (error) {
    return error instanceof ApiError && error.status === 401 ? ANONYMOUS : null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading', user: null });

  const anonymous = useCallback(() => setState(ANONYMOUS), []);

  const refreshUser = useCallback(async () => {
    const next = await fetchState();
    if (next) setState(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchState().then((next) => {
      if (cancelled) return;
      // Could not find out at all (offline at startup): the login page is the safe place to be
      setState(next ?? ANONYMOUS);
    });

    // If the login cannot be renewed any more, any call ends up here and the guards send us to /login
    setSessionExpiredHandler(anonymous);
    return () => {
      cancelled = true;
      setSessionExpiredHandler(() => undefined);
    };
  }, [anonymous]);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      async login(input) {
        const { user } = await authApi.login(input);
        setState({ status: 'authenticated', user });
      },
      async signup(input) {
        const { user } = await authApi.signup(input);
        setState({ status: 'authenticated', user });
      },
      async logout() {
        try {
          await authApi.logout();
        } catch {
          // The server could not be told (offline, error). The person still pressed "Log out", so
          // this browser stops acting logged in either way; the session expires on its own later.
        }
        anonymous();
      },
      refreshUser,
    }),
    [state, anonymous, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
