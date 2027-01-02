import { createWorkspaceSchema } from '@app/shared';
import type { WorkspaceMembership } from '@app/shared';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { workspaceApi } from '../api/endpoints';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { Spinner } from '../components/Spinner';
import { useForm } from '../components/useForm';

type Result =
  { status: 'ready'; workspaces: WorkspaceMembership[] } | { status: 'failed'; message: string };

export function WorkspacesPage() {
  // "attempt" counts loads; an answer is only shown while it belongs to the current attempt, so
  // "Try again" shows the spinner again without setting state inside the effect
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ attempt: number; result: Result } | null>(null);
  const navigate = useNavigate();
  // Set when someone was taken out of a workspace they were looking at
  const notice = (useLocation().state as { notice?: string } | null)?.notice;

  useEffect(() => {
    let cancelled = false;
    workspaceApi.list().then(
      ({ workspaces }) =>
        !cancelled && setAnswer({ attempt, result: { status: 'ready', workspaces } }),
      (error: unknown) =>
        !cancelled &&
        setAnswer({
          attempt,
          result: {
            status: 'failed',
            message: error instanceof ApiError ? error.message : 'Could not load your workspaces.',
          },
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const load = answer?.attempt === attempt ? answer.result : null;
  const reload = () => setAttempt((n) => n + 1);

  const form = useForm<{ name: string }>({
    schema: createWorkspaceSchema,
    async onSubmit(values) {
      const created = await workspaceApi.create(values.name);
      void navigate(`/w/${created.workspace.slug}`);
    },
  });

  return (
    <>
      <h1>Your workspaces</h1>
      {notice ? <Notice tone="info">{notice}</Notice> : null}

      {load === null ? <Spinner label="Loading workspaces" /> : null}
      {load?.status === 'failed' ? (
        <Notice tone="error">
          {load.message}{' '}
          <button className="link-button" type="button" onClick={reload}>
            Try again
          </button>
        </Notice>
      ) : null}
      {load?.status === 'ready' && load.workspaces.length === 0 ? (
        <p className="muted">
          You are not in any workspace yet. Create one below, or accept an invitation from your
          email.
        </p>
      ) : null}
      {load?.status === 'ready' && load.workspaces.length > 0 ? (
        <ul className="workspace-list">
          {load.workspaces.map(({ workspace, role }) => (
            <li key={workspace.id}>
              <Link to={`/w/${workspace.slug}`}>
                <span className="workspace-name">{workspace.name}</span>
                <span className="role-badge">{role}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      <section className="card card-inline">
        <h2>Create a workspace</h2>
        <form onSubmit={(event) => void form.handleSubmit(event)} noValidate>
          {form.formError ? <Notice tone="error">{form.formError}</Notice> : null}
          <Field
            label="Workspace name"
            name="name"
            placeholder="Acme Inc"
            error={form.errors.name}
          />
          <button className="button" type="submit" disabled={form.submitting}>
            {form.submitting ? 'Creating…' : 'Create workspace'}
          </button>
        </form>
      </section>
    </>
  );
}
