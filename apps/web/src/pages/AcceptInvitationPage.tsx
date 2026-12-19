import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { invitationApi } from '../api/endpoints';
import { AuthCard } from '../components/AuthCard';
import { Notice } from '../components/Notice';

/** Lives inside RequireAuth: anonymous visitors log in or sign up first, then land back here. */
export function AcceptInvitationPage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function accept() {
    if (!token || working) return;
    setWorking(true);
    setError(null);
    try {
      const joined = await invitationApi.accept(token);
      void navigate(`/w/${joined.workspace.slug}`, { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
      setWorking(false);
    }
  }

  if (!token) {
    return (
      <AuthCard title="Invitation" footer={<Link to="/">Go to your workspaces</Link>}>
        <Notice tone="error">This invitation link is incomplete. Ask for a new one.</Notice>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="You have been invited"
      subtitle="Accept to join the workspace. You must be logged in with the email address the invitation was sent to."
      footer={<Link to="/">Not now</Link>}
    >
      {error ? <Notice tone="error">{error}</Notice> : null}
      <button className="button" type="button" onClick={() => void accept()} disabled={working}>
        {working ? 'Joining…' : 'Accept invitation'}
      </button>
    </AuthCard>
  );
}
