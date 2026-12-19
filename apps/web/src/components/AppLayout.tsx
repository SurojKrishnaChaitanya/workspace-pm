import { useState } from 'react';
import { Link, Outlet, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { authApi } from '../api/endpoints';
import { useAuth, useUser } from '../auth/useAuth';
import { Notice } from './Notice';

/** Header and page frame for everything behind the login. */
export function AppLayout() {
  const user = useUser();
  const { logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand">
          TaskHive
        </Link>
        <div className="topbar-right">
          <span className="muted" title={user.email}>
            {user.name}
          </span>
          <button
            className="button button-quiet"
            type="button"
            onClick={() => void logout().then(() => navigate('/login', { replace: true }))}
          >
            Log out
          </button>
        </div>
      </header>
      <main className="content">
        {user.emailVerified ? null : <VerifyBanner email={user.email} />}
        <Outlet />
      </main>
    </div>
  );
}

function VerifyBanner({ email }: { email: string }) {
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [sending, setSending] = useState(false);

  async function resend() {
    setSending(true);
    try {
      await authApi.resendVerification();
      setMessage({ tone: 'success', text: 'Sent. Check your inbox.' });
    } catch (error) {
      setMessage({
        tone: 'error',
        text: error instanceof ApiError ? error.message : 'Could not send the email.',
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <Notice tone="info">
      Confirm your email address (<strong>{email}</strong>) to create workspaces or accept
      invitations.{' '}
      <button
        className="link-button"
        type="button"
        onClick={() => void resend()}
        disabled={sending}
      >
        Resend verification email
      </button>
      {message ? <span className={`inline-${message.tone}`}> {message.text}</span> : null}
    </Notice>
  );
}
