import { COMMENT_MAX_LENGTH, can } from '@app/shared';
import type { Comment, Member, Role, Task } from '@app/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { COMMENT_PAGE_SIZE, commentApi } from '../api/collab-endpoints';
import { ConfirmButton } from '../components/ConfirmButton';
import { Notice } from '../components/Notice';
import { useLiveVersion } from '../live/useLive';

interface Props {
  slug: string;
  projectId: string;
  task: Task;
  members: Member[];
  role: Role;
  userId: string;
  /** False in an archived project: comments can be read but nothing changes. */
  archived: boolean;
}

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';

export function CommentsSection({ slug, projectId, task, members, role, userId, archived }: Props) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [posting, setPosting] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const names = useMemo(() => new Map(members.map((m) => [m.userId, m.name])), [members]);

  const mayComment = !archived && can(role, 'comment.create');
  // Someone commented on, edited or deleted a comment of this task
  const liveVersion = useLiveVersion(
    slug,
    (c) => c.resource === 'all' || (c.resource === 'comments' && c.taskId === task.id),
  );
  const shownCount = useRef(0);
  useEffect(() => {
    shownCount.current = comments.length;
  });

  useEffect(() => {
    let cancelled = false;
    commentApi.list(slug, projectId, task.id, 0).then(
      (page) => {
        if (cancelled) return;
        setComments(page.comments);
        setTotal(page.total);
        setLoaded(true);
      },
      (failure: unknown) => {
        if (cancelled) return;
        setError(messageOf(failure));
        setLoaded(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug, projectId, task.id]);

  // A live refresh: read again as many comments as are on screen (at least the first page)
  useEffect(() => {
    if (liveVersion === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const wanted = Math.max(shownCount.current, 1);
        let all: Comment[] = [];
        let total = 0;
        do {
          const page = await commentApi.list(slug, projectId, task.id, all.length);
          all = [...all, ...page.comments];
          total = page.total;
          if (page.comments.length === 0) break;
        } while (all.length < wanted && all.length < total);
        if (cancelled) return;
        setComments(all);
        setTotal(total);
      } catch {
        // A failed refresh keeps what is shown; the next change or reconnect tries again
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [liveVersion, slug, projectId, task.id]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const page = await commentApi.list(slug, projectId, task.id, comments.length);
      setComments((current) => [...current, ...page.comments]);
      setTotal(page.total);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setLoadingMore(false);
    }
  }

  async function post(event: React.FormEvent) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || posting) return;
    setPosting(true);
    setError(null);
    try {
      const { comment } = await commentApi.create(slug, projectId, task.id, body);
      setComments((current) => [...current, comment]);
      setTotal((n) => n + 1);
      setDraft('');
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setPosting(false);
    }
  }

  async function saveEdit() {
    if (!editing || !editing.body.trim()) return;
    setError(null);
    try {
      const { comment } = await commentApi.update(
        slug,
        projectId,
        task.id,
        editing.id,
        editing.body.trim(),
      );
      setComments((current) => current.map((c) => (c.id === comment.id ? comment : c)));
      setEditing(null);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  async function remove(commentId: string) {
    setError(null);
    try {
      await commentApi.remove(slug, projectId, task.id, commentId);
      setComments((current) => current.filter((c) => c.id !== commentId));
      setTotal((n) => n - 1);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  return (
    <section aria-labelledby="comments-heading" className="panel-section">
      <h3 id="comments-heading">Comments{loaded ? ` (${total})` : ''}</h3>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {loaded && comments.length === 0 && !error ? <p className="muted">No comments yet.</p> : null}

      <ul className="comment-list">
        {comments.map((comment) => {
          const mine = comment.authorId === userId;
          const isEditing = editing?.id === comment.id;
          return (
            <li key={comment.id} className="comment">
              <div className="comment-head">
                <strong>{names.get(comment.authorId) ?? 'Former member'}</strong>
                <time dateTime={comment.createdAt} className="muted">
                  {new Date(comment.createdAt).toLocaleString()}
                </time>
                {comment.editedAt ? <span className="muted">(edited)</span> : null}
              </div>
              {isEditing ? (
                <div className="comment-edit">
                  <textarea
                    aria-label="Edit comment"
                    value={editing.body}
                    maxLength={COMMENT_MAX_LENGTH}
                    onChange={(e) => setEditing({ id: comment.id, body: e.target.value })}
                    rows={3}
                  />
                  <div className="row">
                    <button
                      type="button"
                      className="button"
                      disabled={!editing.body.trim()}
                      onClick={() => void saveEdit()}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      className="button button-quiet"
                      onClick={() => setEditing(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <p className="comment-body">{comment.body}</p>
              )}
              {!isEditing && !archived ? (
                <div className="row">
                  {mine && can(role, 'comment.edit', { own: true }) ? (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setEditing({ id: comment.id, body: comment.body })}
                    >
                      Edit
                    </button>
                  ) : null}
                  {can(role, 'comment.delete', { own: mine }) ? (
                    <ConfirmButton label="Delete" onConfirm={() => remove(comment.id)} />
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {comments.length < total ? (
        <button
          type="button"
          className="button button-quiet"
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore
            ? 'Loading…'
            : `Show more (${Math.min(COMMENT_PAGE_SIZE, total - comments.length)} of ${total - comments.length} left)`}
        </button>
      ) : null}

      {mayComment ? (
        <form onSubmit={(event) => void post(event)} className="comment-form">
          <textarea
            aria-label="Add a comment"
            placeholder="Write a comment…"
            value={draft}
            maxLength={COMMENT_MAX_LENGTH}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
          />
          <button className="button" type="submit" disabled={posting || !draft.trim()}>
            {posting ? 'Posting…' : 'Comment'}
          </button>
        </form>
      ) : null}
    </section>
  );
}
