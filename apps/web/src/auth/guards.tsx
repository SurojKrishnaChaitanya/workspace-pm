import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Spinner } from '../components/Spinner';
import { safeInternalPath } from './redirect';
import { useAuth } from './useAuth';

/** Pages that need a login. Anonymous visitors go to /login and come back afterwards. */
export function RequireAuth() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'loading') return <Spinner label="Loading your session" />;
  if (state.status === 'anonymous') {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return <Outlet />;
}

/** Login and signup: someone who is already logged in has no reason to see them. */
export function RequireGuest() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'loading') return <Spinner label="Loading your session" />;
  if (state.status === 'authenticated') {
    const next = safeInternalPath(new URLSearchParams(location.search).get('next'));
    return <Navigate to={next} replace />;
  }
  return <Outlet />;
}
