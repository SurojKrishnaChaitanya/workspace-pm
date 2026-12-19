import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { authApi } from '../api/endpoints';
import { useAuth } from '../auth/useAuth';
import { AuthCard } from '../components/AuthCard';
import { Notice } from '../components/Notice';
import { Spinner } from '../components/Spinner';

type Result = { status: 'working' } | { status: 'done' } | { status: 'failed'; message: string };

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const { state, refreshUser } = useAuth();
  const [result, setResult] = useState<Result>(
    token ? { status: 'working' } : { status: 'failed', message: 'This link is incomplete.' },
  );
  // The link works once. React's development mode runs effects twice, so remember we already used it.
  const used = useRef(false);

  useEffect(() => {
    if (!token || used.current) return;
    used.current = true;

    authApi.verifyEmail(token).then(
      () => {
        setResult({ status: 'done' });
        // If they are logged in here, update the "please verify" banner
        void refreshUser();
      },
      (error: unknown) =>
        setResult({
          status: 'failed',
          message:
            error instanceof ApiError ? error.message : 'Something went wrong. Please try again.',
        }),
    );
  }, [token, refreshUser]);

  const home = state.status === 'authenticated' ? '/' : '/login';

  return (
    <AuthCard title="Email verification">
      {result.status === 'working' ? <Spinner label="Verifying your email" /> : null}
      {result.status === 'done' ? (
        <>
          <Notice tone="success">Your email address is confirmed.</Notice>
          <p>
            <Link className="button" to={home}>
              {state.status === 'authenticated' ? 'Continue' : 'Log in'}
            </Link>
          </p>
        </>
      ) : null}
      {result.status === 'failed' ? (
        <>
          <Notice tone="error">{result.message}</Notice>
          <p className="muted">Log in and use “Resend verification email” to get a fresh link.</p>
          <p>
            <Link className="button" to={home}>
              Continue
            </Link>
          </p>
        </>
      ) : null}
    </AuthCard>
  );
}
