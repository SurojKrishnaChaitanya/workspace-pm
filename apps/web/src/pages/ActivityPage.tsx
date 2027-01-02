import { AUDIT_ACTIONS, can } from '@app/shared';
import type { AuditAction, AuditEvent, Member, WorkspaceMembership } from '@app/shared';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { auditApi } from '../api/collab-endpoints';
import { memberApi, workspaceApi } from '../api/endpoints';
import { ACTION_LABELS, describeEvent } from '../components/activity/describe';
import { Notice } from '../components/Notice';
import { Spinner } from '../components/Spinner';
import '../components/activity/activity.css';

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Who did what in this workspace. Owners and admins only; the server enforces it too. */
export function ActivityPage() {
  const { slug = '' } = useParams();
  const [workspace, setWorkspace] = useState<{
    slug: string;
    value: WorkspaceMembership | 'missing';
  } | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [action, setAction] = useState<AuditAction | ''>('');
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    workspaceApi.get(slug).then(
      (value) => !cancelled && setWorkspace({ slug, value }),
      (failure: unknown) => {
        if (cancelled) return;
        if (failure instanceof ApiError && failure.status === 404) {
          setWorkspace({ slug, value: 'missing' });
        } else {
          setError(messageOf(failure));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const allowed =
    workspace?.slug === slug && workspace.value !== 'missing'
      ? can(workspace.value.role, 'audit.view')
      : false;

  // Names for the people in the events: whoever is still a member
  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    memberApi.list(slug).then(
      (result) => !cancelled && setMembers(result.members),
      () => undefined, // without names the page still works: it says "a former member"
    );
    return () => {
      cancelled = true;
    };
  }, [slug, allowed]);

  // The first page, again whenever the filter changes
  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    auditApi.list(slug, { action }).then(
      (page) => {
        if (cancelled) return;
        setEvents(page.events);
        setCursor(page.nextCursor);
      },
      (failure: unknown) => {
        if (cancelled) return;
        setError(messageOf(failure));
        setEvents([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug, action, allowed]);

  const loadMore = useCallback(async () => {
    if (!cursor) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await auditApi.list(slug, { action, cursor });
      setEvents((current) => [...(current ?? []), ...page.events]);
      setCursor(page.nextCursor);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setLoadingMore(false);
    }
  }, [slug, action, cursor]);

  if (error && !workspace) return <Notice tone="error">{error}</Notice>;
  if (workspace?.slug !== slug) return <Spinner label="Loading activity" />;
  if (workspace.value === 'missing') {
    return (
      <>
        <h1>Workspace not found</h1>
        <p className="muted">It may not exist, or you may not be a member of it.</p>
        <Link to="/">Back to your workspaces</Link>
      </>
    );
  }

  const { workspace: info, role } = workspace.value;
  if (!can(role, 'audit.view')) {
    return (
      <>
        <p className="crumbs">
          <Link to="/">Workspaces</Link> / <Link to={`/w/${slug}`}>{info.name}</Link> / Activity
        </p>
        <h1>Activity</h1>
        <Notice tone="error">Only owners and admins can see the activity log.</Notice>
      </>
    );
  }

  const names = new Map(members.map((m) => [m.userId, m.name]));
  const nameOf = (userId: string) => names.get(userId) ?? null;

  return (
    <>
      <p className="crumbs">
        <Link to="/">Workspaces</Link> / <Link to={`/w/${slug}`}>{info.name}</Link> / Activity
      </p>
      <h1>Activity</h1>
      <p className="muted">
        Who changed what in this workspace: people and access, projects, and anything deleted.
        Events are kept for a year and cannot be edited or removed.
      </p>

      <p>
        <label>
          Show{' '}
          <select
            aria-label="Filter by event type"
            value={action}
            onChange={(e) => {
              // Start again from the newest, with the list shown as loading
              setEvents(null);
              setError(null);
              setAction(e.target.value as AuditAction | '');
            }}
          >
            <option value="">All activity</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {ACTION_LABELS[a]}
              </option>
            ))}
          </select>
        </label>
      </p>

      {error ? <Notice tone="error">{error}</Notice> : null}
      {events === null ? (
        <Spinner label="Loading activity" />
      ) : events.length === 0 && !error ? (
        <p className="muted">Nothing here yet.</p>
      ) : (
        <ol className="activity-list" aria-label="Activity">
          {events.map((event) => (
            <li key={event.id} className="activity-row">
              <span>
                <strong>{nameOf(event.actorId) ?? 'A former member'}</strong>{' '}
                {describeEvent(event, nameOf)}
              </span>
              <time dateTime={event.createdAt} className="muted">
                {when(event.createdAt)}
              </time>
            </li>
          ))}
        </ol>
      )}

      {cursor ? (
        <p>
          <button type="button" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </p>
      ) : null}
    </>
  );
}
