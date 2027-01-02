import { can } from '@app/shared';
import type { WorkspaceMembership } from '@app/shared';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { workspaceApi } from '../api/endpoints';
import { Notice } from '../components/Notice';
import { ProjectsSection } from '../components/ProjectsSection';
import { Spinner } from '../components/Spinner';
import { useLiveVersion } from '../live/useLive';

type Result =
  | { status: 'ready'; data: WorkspaceMembership }
  | { status: 'missing' }
  | { status: 'failed'; message: string };

export function WorkspacePage() {
  const { slug = '' } = useParams();
  // Remember which workspace an answer belongs to: until the answer for THIS slug arrives we show
  // the spinner, and a late answer for a workspace we already left can never be shown by mistake.
  const [answer, setAnswer] = useState<{ slug: string; result: Result } | null>(null);
  // The name, or the person's own role, changed somewhere else
  const liveVersion = useLiveVersion(slug, (c) =>
    ['workspace', 'members', 'all'].includes(c.resource),
  );

  useEffect(() => {
    let cancelled = false;
    workspaceApi.get(slug).then(
      (data) => !cancelled && setAnswer({ slug, result: { status: 'ready', data } }),
      (error: unknown) => {
        if (cancelled) return;
        // A failed live refresh keeps what is on screen, unless the workspace is really gone
        if (liveVersion > 0 && !(error instanceof ApiError && error.status === 404)) return;
        // 404 means "no such workspace OR you are not in it"; the server deliberately does not say which
        const result: Result =
          error instanceof ApiError && error.status === 404
            ? { status: 'missing' }
            : {
                status: 'failed',
                message:
                  error instanceof ApiError ? error.message : 'Could not load this workspace.',
              };
        setAnswer({ slug, result });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug, liveVersion]);

  if (answer?.slug !== slug) return <Spinner label="Loading workspace" />;
  const { result } = answer;

  if (result.status === 'missing') {
    return (
      <>
        <h1>Workspace not found</h1>
        <p className="muted">It may not exist, or you may not be a member of it.</p>
        <Link to="/">Back to your workspaces</Link>
      </>
    );
  }
  if (result.status === 'failed') return <Notice tone="error">{result.message}</Notice>;

  const { workspace, role } = result.data;
  return (
    <>
      <p className="crumbs">
        <Link to="/">Workspaces</Link> / {workspace.name}
      </p>
      <h1>{workspace.name}</h1>
      <p>
        Your role: <span className="role-badge">{role}</span>
      </p>
      <p>
        <Link to={`/w/${slug}/settings`}>Team settings</Link>
        {can(role, 'audit.view') ? (
          <>
            {' · '}
            <Link to={`/w/${slug}/activity`}>Activity</Link>
          </>
        ) : null}
        {can(role, 'billing.view') ? (
          <>
            {' · '}
            <Link to={`/w/${slug}/billing`}>Plan and billing</Link>
          </>
        ) : null}
      </p>
      <ProjectsSection slug={slug} role={role} />
    </>
  );
}
