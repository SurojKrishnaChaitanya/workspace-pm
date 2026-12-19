import { PASSWORD_MIN_LENGTH, passwordSchema } from '@app/shared';
import { useState } from 'react';
import { z } from 'zod';
import { Link, useSearchParams } from 'react-router-dom';
import { authApi } from '../api/endpoints';
import { AuthCard } from '../components/AuthCard';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { useForm } from '../components/useForm';

// The token comes from the link; the person only types the new password (twice)
const formSchema = z
  .object({ password: passwordSchema, confirm: z.string() })
  .refine((v) => v.password === v.confirm, {
    path: ['confirm'],
    message: 'Passwords do not match',
  });

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [done, setDone] = useState(false);

  const form = useForm<{ password: string; confirm: string }>({
    schema: formSchema,
    async onSubmit(values) {
      await authApi.resetPassword({ token, password: values.password });
      setDone(true);
    },
  });

  if (!token) {
    return (
      <AuthCard title="Reset your password" footer={<Link to="/login">Back to log in</Link>}>
        <Notice tone="error">
          This link is incomplete. <Link to="/forgot-password">Request a new one</Link>.
        </Notice>
      </AuthCard>
    );
  }

  if (done) {
    return (
      <AuthCard title="Password updated">
        <Notice tone="success">Your password was changed. You can log in with it now.</Notice>
        <p>
          <Link className="button" to="/login">
            Log in
          </Link>
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password" footer={<Link to="/login">Back to log in</Link>}>
      <form onSubmit={(event) => void form.handleSubmit(event)} noValidate>
        {form.formError ? (
          <Notice tone="error">
            {form.formError} <Link to="/forgot-password">Request a new link</Link>.
          </Notice>
        ) : null}
        <Field
          label="New password"
          name="password"
          type="password"
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
          error={form.errors.password}
        />
        <Field
          label="Repeat the new password"
          name="confirm"
          type="password"
          autoComplete="new-password"
          error={form.errors.confirm}
        />
        <button className="button" type="submit" disabled={form.submitting}>
          {form.submitting ? 'Saving…' : 'Change password'}
        </button>
      </form>
    </AuthCard>
  );
}
