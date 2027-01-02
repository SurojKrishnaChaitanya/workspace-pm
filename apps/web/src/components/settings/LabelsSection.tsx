import { can, createLabelSchema } from '@app/shared';
import type { Label, Role } from '@app/shared';
import { useEffect, useState } from 'react';
import { ApiError } from '../../api/client';
import { labelAdminApi } from '../../api/collab-endpoints';
import { labelApi } from '../../api/endpoints';
import { ConfirmButton } from '../ConfirmButton';
import { Notice } from '../Notice';
import { Spinner } from '../Spinner';
import { useLiveVersion } from '../../live/useLive';

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';

/** The workspace's labels. Editors add them, owners and admins delete them. */
export function LabelsSection({ slug, role }: { slug: string; role: Role }) {
  const [labels, setLabels] = useState<Label[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState('#6b7280');
  const [busy, setBusy] = useState(false);
  const liveVersion = useLiveVersion(slug, (c) => ['labels', 'all'].includes(c.resource));

  useEffect(() => {
    let cancelled = false;
    labelApi.list(slug).then(
      (result) => !cancelled && setLabels(result.labels),
      (failure: unknown) => {
        if (cancelled) return;
        setError(messageOf(failure));
        setLabels([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [slug, liveVersion]);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const parsed = createLabelSchema.safeParse({ name, color });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the label');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { label } = await labelAdminApi.create(slug, parsed.data);
      setLabels((current) =>
        [...(current ?? []), label].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setName('');
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await labelAdminApi.remove(slug, id);
      setLabels((current) => (current ?? []).filter((l) => l.id !== id));
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  return (
    <section className="card card-inline">
      <h2>Labels</h2>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {labels === null ? <Spinner label="Loading labels" /> : null}
      {labels?.length === 0 ? <p className="muted">No labels yet.</p> : null}
      <ul className="member-list">
        {labels?.map((label) => (
          <li key={label.id} className="member-row">
            <span className="chip chip-label" style={{ background: label.color }}>
              {label.name}
            </span>
            {can(role, 'label.delete') ? (
              <ConfirmButton
                label="Delete"
                confirmLabel="Yes, delete label"
                onConfirm={() => remove(label.id)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {can(role, 'label.create') ? (
        <form className="row" onSubmit={(event) => void create(event)} noValidate>
          <input
            aria-label="Label name"
            placeholder="New label"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            type="color"
            aria-label="Label colour"
            value={color}
            onChange={(e) => setColor(e.target.value)}
          />
          <button className="button" type="submit" disabled={busy || !name.trim()}>
            Add label
          </button>
        </form>
      ) : null}
    </section>
  );
}
