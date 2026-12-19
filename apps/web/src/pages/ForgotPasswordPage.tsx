import { forgotPasswordSchema } from '@app/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { authApi } from '../api/endpoints';
import { AuthCard } from '../components/AuthCard';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { useForm } from '../components/useForm';

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const form = useForm<{ email: string }>({
    schema: forgotPasswordSchema,
    async onSubmit(values) {
      await authApi.forgotPassword(values);
      setSent(true);
    },
  });

  return (
    <AuthCard
      title="Reset your password"
      subtitle="Enter your email and we will send you a link."
      footer={<Link to="/login">Back to log in</Link>}
    >
      {sent ? (
        // Same message whether or not the address has an account, like the server's answer
        <Notice tone="success">
          If an account exists for that email, a reset link is on its way. It works for one hour.
        </Notice>
      ) : (
        <form onSubmit={(event) => void form.handleSubmit(event)} noValidate>
          {form.formError ? <Notice tone="error">{form.formError}</Notice> : null}
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            error={form.errors.email}
          />
          <button className="button" type="submit" disabled={form.submitting}>
            {form.submitting ? 'Sending…' : 'Send reset link'}
          </button>
        </form>
      )}
    </AuthCard>
  );
}
