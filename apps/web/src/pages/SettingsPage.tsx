import { can } from '@app/shared';
import type { WorkspaceMembership } from '@app/shared';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { workspaceApi } from '../api/endpoints';
import { useUser } from '../auth/useAuth';
import { InvitationsSection } from '../components/settings/InvitationsSection';
import { LabelsSection } from '../components/settings/LabelsSection';
import { MembersSection } from '../components/settings/MembersSection';
import { RenameSection } from '../components/settings/RenameSection';
import { Notice } from '../components/Notice';
import { Spinner } from '../components/Spinner';
import { useLiveVersion } from '../live/useLive';
import '../components/settings/settings.css';

type Result =
  | { status: 'ready'; data: WorkspaceMembership }
  | { status: 'missing' }
  | { status: 'failed'; message: string };

/** Team settings: the name, the people, who is invited, and the labels. */
export function SettingsPage() {
  const { slug = '' } = useParams();
  const user = useUser();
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
        if (liveVersion > 0 && !(error instanceof ApiError && error.status === 404)) return;
        setAnswer({
          slug,
          result:
            error instanceof ApiError && error.status === 404
              ? { status: 'missing' }
              : {
                  status: 'failed',
                  message: error instanceof ApiError ? error.message : 'Could not load settings.',
                },
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug, liveVersion]);

  if (answer?.slug !== slug) return <Spinner label="Loading settings" />;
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
  const rename = (name: string) =>
    setAnswer({
      slug,
      result: { status: 'ready', data: { ...result.data, workspace: { ...workspace, name } } },
    });

  return (
    <>
      <p className="crumbs">
        <Link to="/">Workspaces</Link> / <Link to={`/w/${slug}`}>{workspace.name}</Link> / Settings
      </p>
      <h1>Team settings</h1>
      {can(role, 'workspace.rename') ? (
        <RenameSection slug={slug} name={workspace.name} onRenamed={rename} />
      ) : null}
      <MembersSection slug={slug} role={role} userId={user.id} />
      {can(role, 'member.invite') ? <InvitationsSection slug={slug} role={role} /> : null}
      <LabelsSection slug={slug} role={role} />
    </>
  );
}
