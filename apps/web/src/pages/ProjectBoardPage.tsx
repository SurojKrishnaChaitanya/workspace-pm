import { can } from '@app/shared';
import type { Label, Member, Project, Task, WorkspaceMembership } from '@app/shared';
import { useEffect, useState } from 'react';
import { Link, useMatch, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { labelApi, memberApi, projectApi, taskApi, workspaceApi } from '../api/endpoints';
import { Board } from '../board/Board';
import { Notice } from '../components/Notice';
import { useUser } from '../auth/useAuth';
import { Spinner } from '../components/Spinner';
import { useLiveVersion } from '../live/useLive';

interface Loaded {
  /** When this load began: the board only takes it over if nothing was changed here since */
  startedAt: number;
  membership: WorkspaceMembership;
  project: Project;
  tasks: Task[];
  labels: Label[];
  members: Member[];
}

type Result =
  { status: 'ready'; data: Loaded } | { status: 'missing' } | { status: 'failed'; message: string };

async function load(slug: string, projectId: string): Promise<Loaded> {
  const startedAt = Date.now();
  const [membership, { project }, tasks, { labels }, { members }] = await Promise.all([
    workspaceApi.get(slug),
    projectApi.get(slug, projectId),
    taskApi.listAll(slug, projectId),
    labelApi.list(slug),
    memberApi.list(slug),
  ]);
  return { startedAt, membership, project, tasks, labels, members };
}

export function ProjectBoardPage() {
  const { slug = '', projectId = '' } = useParams();
  const user = useUser();
  // The address of an open task is the board's address plus /tasks/<id>; the board stays loaded
  const taskMatch = useMatch('/w/:slug/projects/:projectId/tasks/:taskId');
  const selectedTaskId = taskMatch?.params.taskId ?? null;
  const [attempt, setAttempt] = useState(0);
  // An answer is shown only while it belongs to this address and this attempt
  const [answer, setAnswer] = useState<{ key: string; result: Result } | null>(null);
  const key = `${slug}/${projectId}/${attempt}`;
  // Someone changed this project's tasks, the project itself, the labels or the team
  const liveVersion = useLiveVersion(
    slug,
    (c) =>
      ['tasks', 'projects', 'labels', 'members', 'workspace', 'all'].includes(c.resource) &&
      (c.projectId === undefined || c.projectId === projectId),
  );

  useEffect(() => {
    let cancelled = false;
    load(slug, projectId).then(
      (data) => !cancelled && setAnswer({ key, result: { status: 'ready', data } }),
      (error: unknown) => {
        if (cancelled) return;
        // A failed live refresh keeps the board that is shown, unless the project is really gone
        if (liveVersion > 0 && !(error instanceof ApiError && error.status === 404)) return;
        // 404: no such workspace or project, or not yours. The server does not say which.
        const result: Result =
          error instanceof ApiError && error.status === 404
            ? { status: 'missing' }
            : {
                status: 'failed',
                message: error instanceof ApiError ? error.message : 'Could not load this project.',
              };
        setAnswer({ key, result });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug, projectId, key, liveVersion]);

  if (answer?.key !== key) return <Spinner label="Loading project" />;
  const { result } = answer;

  if (result.status === 'missing') {
    return (
      <>
        <h1>Project not found</h1>
        <p className="muted">It may not exist, or you may not be a member of this workspace.</p>
        <Link to={`/w/${slug}`}>Back to the workspace</Link>
      </>
    );
  }
  if (result.status === 'failed') {
    return (
      <Notice tone="error">
        {result.message}{' '}
        <button className="link-button" type="button" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      </Notice>
    );
  }

  const { membership, project, tasks, labels, members } = result.data;
  const archived = project.archivedAt !== null;
  const canEdit =
    !archived && can(membership.role, 'task.move') && can(membership.role, 'task.create');

  return (
    <>
      <p className="crumbs">
        <Link to="/">Workspaces</Link> / <Link to={`/w/${slug}`}>{membership.workspace.name}</Link>{' '}
        / {project.name}
      </p>
      <div className="board-head">
        <h1>{project.name}</h1>
        <span className="project-key">{project.key}</span>
      </div>
      {project.description ? <p className="muted">{project.description}</p> : null}
      {archived ? (
        <Notice tone="info">
          This project is archived. You can look, but not change anything.
        </Notice>
      ) : null}
      {/* A new key remounts the board, so "Try again" and other projects start from a clean slate */}
      <Board
        key={key}
        slug={slug}
        project={project}
        initialTasks={tasks}
        freshAt={result.data.startedAt}
        labels={labels}
        members={members}
        canEdit={canEdit}
        role={membership.role}
        userId={user.id}
        selectedTaskId={selectedTaskId}
      />
    </>
  );
}
