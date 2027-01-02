import { Outlet, useNavigate, useParams } from 'react-router-dom';
import { useLiveGone } from './useLive';

/**
 * Wraps every page inside a workspace. Keeps one live connection open while the person is in it,
 * and if they are removed from the workspace while looking at it, takes them out at once.
 */
export function WorkspaceLive() {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  useLiveGone(
    slug,
    () =>
      void navigate('/', {
        replace: true,
        state: { notice: 'You are no longer a member of that workspace.' },
      }),
  );
  return <Outlet />;
}
