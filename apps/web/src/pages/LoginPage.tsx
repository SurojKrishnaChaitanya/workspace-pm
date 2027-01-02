import { loginSchema } from '@app/shared';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { safeInternalPath } from '../auth/redirect';
import { AuthCard } from '../components/AuthCard';
import { GoogleButton } from '../components/GoogleButton';
import { ssoErrorMessage } from '../components/sso-messages';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { useForm } from '../components/useForm';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeInternalPath(params.get('next'));
  const ssoError = ssoErrorMessage(params.get('sso_error'));

  const form = useForm<{ email: string; password: string }>({
    schema: loginSchema,
    async onSubmit(values) {
      await login(values);
      void navigate(next, { replace: true });
    },
  });

  return (
    <AuthCard
      title="Log in"
      subtitle="Welcome back."
      footer={
        <>
          New to TaskHive?{' '}
          <Link to={`/signup${params.get('next') ? `?next=${encodeURIComponent(next)}` : ''}`}>
            Create an account
          </Link>
        </>
      }
    >
      {ssoError ? <Notice tone="error">{ssoError}</Notice> : null}
      <GoogleButton />
      <form onSubmit={(event) => void form.handleSubmit(event)} noValidate>
        {form.formError ? <Notice tone="error">{form.formError}</Notice> : null}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          error={form.errors.email}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          error={form.errors.password}
        />
        <p className="aside">
          <Link to="/forgot-password">Forgot your password?</Link>
        </p>
        <button className="button" type="submit" disabled={form.submitting}>
          {form.submitting ? 'Logging in…' : 'Log in'}
        </button>
      </form>
    </AuthCard>
  );
}
