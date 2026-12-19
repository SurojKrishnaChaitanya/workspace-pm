import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ZodType } from 'zod';
import { ApiError, fieldErrors } from '../api/client';

/**
 * Shared form behaviour: check the input in the browser first (same rules as the server, taken
 * from the shared package), then submit, then show either field messages or one general error.
 * The server still checks everything again; this only saves a round trip and explains mistakes.
 */
export function useForm<Values extends Record<string, string>>({
  schema,
  onSubmit,
}: {
  schema: ZodType<unknown>;
  onSubmit: (values: Values) => Promise<void>;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // State only updates on the next render, so two submits in the same instant (Enter pressed twice)
  // would both see "not submitting". A ref changes immediately.
  const inFlight = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    const parsed = schema.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? '');
        if (key && !(key in next)) next[key] = issue.message;
      }
      setErrors(next);
      setFormError(null);
      return;
    }

    setErrors({});
    setFormError(null);
    inFlight.current = true;
    setSubmitting(true);
    try {
      // The checked version: trimmed, lower-cased email and so on, exactly as the server will see it
      await onSubmit(parsed.data as Values);
    } catch (error) {
      const fromServer = fieldErrors(error);
      if (Object.keys(fromServer).length > 0) {
        setErrors(fromServer);
      } else {
        setFormError(
          error instanceof ApiError ? error.message : 'Something went wrong. Please try again.',
        );
      }
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return { errors, formError, submitting, handleSubmit };
}
