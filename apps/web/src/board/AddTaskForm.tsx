import { createTaskSchema } from '@app/shared';
import type { Task } from '@app/shared';
import { useState } from 'react';
import { taskApi } from '../api/endpoints';
import { useForm } from '../components/useForm';

const titleOnly = createTaskSchema.pick({ title: true });

/** One-line "add a task" box at the bottom of a column. */
export function AddTaskForm({
  slug,
  projectId,
  columnId,
  columnName,
  onCreated,
}: {
  slug: string;
  projectId: string;
  columnId: string;
  columnName: string;
  onCreated: (task: Task) => void;
}) {
  // Changing the key gives a fresh, empty form after each successful add
  const [round, setRound] = useState(0);
  const form = useForm<{ title: string }>({
    schema: titleOnly,
    async onSubmit({ title }) {
      const { task } = await taskApi.create(slug, projectId, { title, columnId });
      onCreated(task);
      setRound((n) => n + 1);
    },
  });

  return (
    <form
      key={round}
      className="add-task"
      onSubmit={(event) => void form.handleSubmit(event)}
      noValidate
    >
      <input
        name="title"
        placeholder="+ Add a task"
        aria-label={`Add a task to ${columnName}`}
        aria-invalid={form.errors.title ? true : undefined}
        disabled={form.submitting}
        autoComplete="off"
      />
      {form.errors.title ? (
        <p className="field-error" role="alert">
          {form.errors.title}
        </p>
      ) : null}
      {form.formError ? (
        <p className="field-error" role="alert">
          {form.formError}
        </p>
      ) : null}
    </form>
  );
}
