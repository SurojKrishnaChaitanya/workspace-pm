import { PASSWORD_MIN_LENGTH, signupSchema } from '@app/shared';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { safeInternalPath } from '../auth/redirect';
import { AuthCard } from '../components/AuthCard';
import { GoogleButton } from '../components/GoogleButton';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { useForm } from '../components/useForm';

export function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeInternalPath(params.get('next'));

  const form = useForm<{ name: string; email: string; password: string }>({
    schema: signupSchema,
    async onSubmit(values) {
      await signup(values);
      void navigate(next, { replace: true });
    },
  });

  return (
    <AuthCard
      title="Create your account"
      subtitle="Free while we build. No card needed."
      footer={
        <>
          Already have an account?{' '}
          <Link to={`/login${params.get('next') ? `?next=${encodeURIComponent(next)}` : ''}`}>
            Log in
          </Link>
        </>
      }
    >
      <GoogleButton />
      <form onSubmit={(event) => void form.handleSubmit(event)} noValidate>
        {form.formError ? <Notice tone="error">{form.formError}</Notice> : null}
        <Field label="Your name" name="name" autoComplete="name" error={form.errors.name} />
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
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN_LENGTH} characters. A few random words work well.`}
          error={form.errors.password}
        />
        <button className="button" type="submit" disabled={form.submitting}>
          {form.submitting ? 'Creating account…' : 'Create account'}
        </button>
      </form>
    </AuthCard>
  );
}
