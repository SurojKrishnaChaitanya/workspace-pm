import { renameWorkspaceSchema } from '@app/shared';
import { useState } from 'react';
import { teamApi } from '../../api/collab-endpoints';
import { Field } from '../Field';
import { Notice } from '../Notice';
import { useForm } from '../useForm';

export function RenameSection({
  slug,
  name,
  onRenamed,
}: {
  slug: string;
  name: string;
  onRenamed: (name: string) => void;
}) {
  const [saved, setSaved] = useState(false);
  const form = useForm<{ name: string }>({
    schema: renameWorkspaceSchema,
    async onSubmit(values) {
      const { workspace } = await teamApi.rename(slug, values.name);
      onRenamed(workspace.name);
      setSaved(true);
    },
  });

  return (
    <section className="card card-inline">
      <h2>Workspace name</h2>
      <form onSubmit={(event) => void form.handleSubmit(event)} noValidate>
        {form.formError ? <Notice tone="error">{form.formError}</Notice> : null}
        <Field
          label="Name"
          name="name"
          defaultValue={name}
          error={form.errors.name}
          onChange={() => setSaved(false)}
        />
        <button className="button" type="submit" disabled={form.submitting}>
          {form.submitting ? 'Saving…' : 'Rename'}
        </button>
        {saved ? (
          <span className="inline-success" role="status">
            {' '}
            Saved.
          </span>
        ) : null}
      </form>
    </section>
  );
}
