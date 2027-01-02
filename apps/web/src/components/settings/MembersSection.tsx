import { assignableRoles, can, canManageMember } from '@app/shared';
import type { Member, Role } from '@app/shared';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { teamApi } from '../../api/collab-endpoints';
import { memberApi } from '../../api/endpoints';
import { ConfirmButton } from '../ConfirmButton';
import { Notice } from '../Notice';
import { Spinner } from '../Spinner';
import { useLiveVersion } from '../../live/useLive';

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';

export function MembersSection({
  slug,
  role,
  userId,
}: {
  slug: string;
  role: Role;
  userId: string;
}) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  // Bumping this re-reads the list: after every change we show what the server now holds
  const [version, setVersion] = useState(0);
  const liveVersion = useLiveVersion(slug, (c) => ['members', 'all'].includes(c.resource));

  useEffect(() => {
    let cancelled = false;
    memberApi.list(slug).then(
      (result) => !cancelled && setMembers(result.members),
      (failure: unknown) => {
        if (cancelled) return;
        setError(messageOf(failure));
        setMembers((current) => current ?? []);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug, version, liveVersion]);

  /** Runs a change, then re-reads the list: what is shown is always what the server holds. */
  async function change(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(messageOf(failure));
    }
    setVersion((n) => n + 1);
  }

  return (
    <section className="card card-inline">
      <h2>Members</h2>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {members === null ? <Spinner label="Loading members" /> : null}
      <ul className="member-list">
        {members?.map((member) => {
          const isMe = member.userId === userId;
          const manageable = !isMe && canManageMember(role, member.role);
          return (
            <li key={member.userId} className="member-row">
              <div>
                <strong>{member.name}</strong>
                {isMe ? <span className="muted"> (you)</span> : null}
                <div className="muted">{member.email}</div>
              </div>
              <div className="row">
                {manageable ? (
                  <select
                    aria-label={`Role of ${member.name}`}
                    value={member.role}
                    onChange={(e) =>
                      void change(() => teamApi.setRole(slug, member.userId, e.target.value))
                    }
                  >
                    {assignableRoles(role).map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="role-badge">{member.role}</span>
                )}
                {manageable && can(role, 'member.remove') ? (
                  <ConfirmButton
                    label="Remove"
                    onConfirm={() => change(() => teamApi.removeMember(slug, member.userId))}
                  />
                ) : null}
                {isMe && member.role !== 'owner' && can(role, 'member.leave') ? (
                  <ConfirmButton
                    label="Leave workspace"
                    onConfirm={async () => {
                      try {
                        await teamApi.removeMember(slug, userId);
                        void navigate('/');
                      } catch (failure) {
                        setError(messageOf(failure));
                      }
                    }}
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
