import { can, createProjectSchema } from '@app/shared';
import type { Project, Role } from '@app/shared';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { projectApi } from '../api/endpoints';
import { Field } from './Field';
import { Notice } from './Notice';
import { Spinner } from './Spinner';
import { useLiveVersion } from '../live/useLive';
import { useForm } from './useForm';
import '../board/board.css';

type Result = { status: 'ready'; projects: Project[] } | { status: 'failed'; message: string };

/** The projects of one workspace, and (for owners and admins) a form to start a new one. */
export function ProjectsSection({ slug, role }: { slug: string; role: Role }) {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; result: Result } | null>(null);
  const navigate = useNavigate();
  const key = `${slug}/${attempt}`;
  // Someone added, renamed or archived a project
  const liveVersion = useLiveVersion(slug, (c) => ['projects', 'all'].includes(c.resource));

  useEffect(() => {
    let cancelled = false;
    projectApi.list(slug).then(
      ({ projects }) => !cancelled && setAnswer({ key, result: { status: 'ready', projects } }),
      (error: unknown) =>
        !cancelled &&
        liveVersion === 0 && // a failed live refresh keeps the list that is shown
        setAnswer({
          key,
          result: {
            status: 'failed',
            message: error instanceof ApiError ? error.message : 'Could not load the projects.',
          },
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [slug, key, liveVersion]);

  const [limitReached, setLimitReached] = useState(false);
  const form = useForm<{ name: string; key: string }>({
    schema: createProjectSchema,
    async onSubmit(values) {
      try {
        const { project } = await projectApi.create(slug, {
          name: values.name,
          key: values.key,
          description: '',
        });
        void navigate(`/w/${slug}/projects/${project.id}`);
      } catch (error) {
        // The plan's project limit: besides the message, show where to upgrade
        setLimitReached(error instanceof ApiError && error.code === 'PLAN_LIMIT');
        throw error;
      }
    },
  });

  const load = answer?.key === key ? answer.result : null;

  return (
    <section className="card card-inline">
      <h2>Projects</h2>
      {load === null ? <Spinner label="Loading projects" /> : null}
      {load?.status === 'failed' ? (
        <Notice tone="error">
          {load.message}{' '}
          <button className="link-button" type="button" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </Notice>
      ) : null}
      {load?.status === 'ready' && load.projects.length === 0 ? (
        <p className="muted">
          No projects yet.
          {can(role, 'project.create')
            ? ' Create the first one below.'
            : ' An admin can create one.'}
        </p>
      ) : null}
      {load?.status === 'ready' && load.projects.length > 0 ? (
        <ul className="project-list">
          {load.projects.map((project) => (
            <li key={project.id}>
              <Link to={`/w/${slug}/projects/${project.id}`}>
                <span className="project-key">{project.key}</span>
                <span className="project-name">{project.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {can(role, 'project.create') ? (
        <form onSubmit={(event) => void form.handleSubmit(event)} noValidate>
          <h3>New project</h3>
          {form.formError ? (
            <Notice tone="error">
              {form.formError}
              {limitReached ? (
                can(role, 'billing.view') ? (
                  <>
                    {' '}
                    <Link to={`/w/${slug}/billing`}>See plans</Link>
                  </>
                ) : (
                  ' Ask a workspace owner to upgrade.'
                )
              ) : null}
            </Notice>
          ) : null}
          <div className="project-form-row">
            <Field
              label="Project name"
              name="name"
              placeholder="Website"
              error={form.errors.name}
            />
            <Field
              label="Key"
              name="key"
              placeholder="WEB"
              hint="2–6 letters or digits, e.g. WEB-12"
              error={form.errors.key}
            />
          </div>
          <button className="button" type="submit" disabled={form.submitting}>
            {form.submitting ? 'Creating…' : 'Create project'}
          </button>
        </form>
      ) : null}
    </section>
  );
}
