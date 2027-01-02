import { assignableRoles, createInvitationSchema } from '@app/shared';
import type { Invitation, Role } from '@app/shared';
import { useEffect, useState } from 'react';
import { ApiError } from '../../api/client';
import { teamApi } from '../../api/collab-endpoints';
import { ConfirmButton } from '../ConfirmButton';
import { Field } from '../Field';
import { Notice } from '../Notice';
import { Spinner } from '../Spinner';
import { useForm } from '../useForm';
import { useLiveVersion } from '../../live/useLive';

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';

/** Open invitations and a form to send one. Only for people who may invite. */
export function InvitationsSection({ slug, role }: { slug: string; role: Role }) {
  const [invitations, setInvitations] = useState<Invitation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const roles = assignableRoles(role);
  const liveVersion = useLiveVersion(slug, (c) => ['invitations', 'all'].includes(c.resource));

  useEffect(() => {
    let cancelled = false;
    teamApi.invitations(slug).then(
      (result) => !cancelled && setInvitations(result.invitations),
      (failure: unknown) => {
        if (cancelled) return;
        setError(messageOf(failure));
        setInvitations([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug, liveVersion]);

  const form = useForm<{ email: string; role: string }>({
    schema: createInvitationSchema,
    async onSubmit(values) {
      const { invitation } = await teamApi.invite(slug, {
        email: values.email,
        role: values.role as 'admin' | 'member' | 'viewer',
      });
      setInvitations((current) => [...(current ?? []), invitation]);
      setRound((n) => n + 1); // a fresh, empty form
    },
  });

  async function revoke(id: string) {
    setError(null);
    try {
      await teamApi.revokeInvitation(slug, id);
      setInvitations((current) => (current ?? []).filter((i) => i.id !== id));
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  return (
    <section className="card card-inline">
      <h2>Invitations</h2>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {invitations === null ? <Spinner label="Loading invitations" /> : null}
      {invitations?.length === 0 ? <p className="muted">No open invitations.</p> : null}
      <ul className="member-list">
        {invitations?.map((invitation) => (
          <li key={invitation.id} className="member-row">
            <div>
              <strong>{invitation.email}</strong>
              <div className="muted">
                {invitation.role}, expires {new Date(invitation.expiresAt).toLocaleDateString()}
              </div>
            </div>
            <ConfirmButton label="Revoke" onConfirm={() => revoke(invitation.id)} />
          </li>
        ))}
      </ul>

      <form key={round} onSubmit={(event) => void form.handleSubmit(event)} noValidate>
        <h3>Invite someone</h3>
        {form.formError ? <Notice tone="error">{form.formError}</Notice> : null}
        <div className="project-form-row">
          <Field label="Email" name="email" type="email" error={form.errors.email} />
          <div className="field">
            <label htmlFor="invite-role">Role</label>
            <select id="invite-role" name="role" defaultValue="member">
              {roles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
        </div>
        <button className="button" type="submit" disabled={form.submitting}>
          {form.submitting ? 'Inviting…' : 'Send invitation'}
        </button>
      </form>
    </section>
  );
}
