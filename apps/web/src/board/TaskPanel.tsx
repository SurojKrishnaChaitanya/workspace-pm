import { can, createLabelSchema, updateTaskSchema, PRIORITIES } from '@app/shared';
import type { Column, Label, Member, Priority, Role, Task, UpdateTaskInput } from '@app/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, fieldErrors } from '../api/client';
import { labelAdminApi, taskEditApi } from '../api/collab-endpoints';
import { ConfirmButton } from '../components/ConfirmButton';
import { Notice } from '../components/Notice';
import { CommentsSection } from './CommentsSection';
import './panel.css';

export interface TaskPanelProps {
  slug: string;
  projectId: string;
  task: Task;
  columns: Column[];
  labels: Label[];
  members: Member[];
  role: Role;
  userId: string;
  archived: boolean;
  closeHref: string;
  onSaved: (task: Task) => void;
  onDeleted: (taskId: string) => void;
  onLabelCreated: (label: Label) => void;
}

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';

interface Draft {
  title: string;
  description: string;
  assigneeId: string; // '' = nobody
  priority: Priority;
  dueDate: string; // '' = none
}

const draftOf = (task: Task): Draft => ({
  title: task.title,
  description: task.description,
  assigneeId: task.assigneeId ?? '',
  priority: task.priority,
  dueDate: task.dueDate ?? '',
});

/** Only the fields that differ from the saved task, in the shape the server expects. */
function changesOf(task: Task, draft: Draft): UpdateTaskInput {
  const changes: UpdateTaskInput = {};
  if (draft.title.trim() !== task.title) changes.title = draft.title;
  if (draft.description !== task.description) changes.description = draft.description;
  if (draft.assigneeId !== (task.assigneeId ?? '')) changes.assigneeId = draft.assigneeId || null;
  if (draft.priority !== task.priority) changes.priority = draft.priority;
  if (draft.dueDate !== (task.dueDate ?? '')) changes.dueDate = draft.dueDate || null;
  return changes;
}

export function TaskPanel(props: TaskPanelProps) {
  const { task, archived, role, userId, closeHref } = props;
  const mayEdit = !archived && can(role, 'task.update');
  const mayDelete = !archived && can(role, 'task.delete', { own: task.createdBy === userId });
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setError(null);
    try {
      await taskEditApi.remove(props.slug, props.projectId, task.id);
      props.onDeleted(task.id);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  return (
    <aside className="panel" role="dialog" aria-label={`Task ${task.ref}`}>
      <div className="panel-head">
        <span className="card-ref">{task.ref}</span>
        <Link to={closeHref} className="button button-quiet" aria-label="Close task">
          Close
        </Link>
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}

      {mayEdit ? <EditForm key={`edit-${task.id}`} {...props} /> : <ReadOnlyDetails {...props} />}
      <LabelPicker {...props} mayEdit={mayEdit} />
      <CommentsSection
        key={`comments-${task.id}`}
        slug={props.slug}
        projectId={props.projectId}
        task={task}
        members={props.members}
        role={role}
        userId={userId}
        archived={archived}
      />
      {mayDelete ? (
        <div className="panel-section">
          <ConfirmButton label="Delete task" onConfirm={remove} />
        </div>
      ) : null}
    </aside>
  );
}

function ReadOnlyDetails({ task, members }: TaskPanelProps) {
  const assignee = members.find((m) => m.userId === task.assigneeId);
  return (
    <section className="panel-section">
      <h2 className="panel-title">{task.title}</h2>
      {task.description ? <p className="comment-body">{task.description}</p> : null}
      <dl className="facts">
        <dt>Assignee</dt>
        <dd>{task.assigneeId ? (assignee?.name ?? 'Former member') : 'Nobody'}</dd>
        <dt>Priority</dt>
        <dd>{task.priority}</dd>
        <dt>Due</dt>
        <dd>{task.dueDate ?? 'No date'}</dd>
      </dl>
    </section>
  );
}

function EditForm({ slug, projectId, task, members, onSaved }: TaskPanelProps) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(task));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const changes = changesOf(task, draft);
  const dirty = Object.keys(changes).length > 0;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };
  // Someone who left the workspace can still be the assignee of an old task: keep showing that
  const knownAssignee = !draft.assigneeId || members.some((m) => m.userId === draft.assigneeId);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!dirty || saving) return;
    const parsed = updateTaskSchema.safeParse(changes);
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? 'form');
        if (!(key in next)) next[key] = issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setFormError(null);
    setSaving(true);
    try {
      const { task: updated } = await taskEditApi.update(slug, projectId, task.id, parsed.data);
      onSaved(updated);
      setDraft(draftOf(updated));
      setSaved(true);
    } catch (failure) {
      const fromServer = fieldErrors(failure);
      if (Object.keys(fromServer).length > 0) setErrors(fromServer);
      else setFormError(messageOf(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="panel-section" onSubmit={(event) => void save(event)} noValidate>
      {formError ? <Notice tone="error">{formError}</Notice> : null}

      <div className="field">
        <label htmlFor="task-title">Title</label>
        <input
          id="task-title"
          value={draft.title}
          aria-invalid={errors.title ? true : undefined}
          onChange={(e) => set('title', e.target.value)}
        />
        {errors.title ? (
          <p className="field-error" role="alert">
            {errors.title}
          </p>
        ) : null}
      </div>

      <div className="field">
        <label htmlFor="task-description">Description</label>
        <textarea
          id="task-description"
          rows={5}
          value={draft.description}
          aria-invalid={errors.description ? true : undefined}
          onChange={(e) => set('description', e.target.value)}
        />
        {errors.description ? (
          <p className="field-error" role="alert">
            {errors.description}
          </p>
        ) : null}
      </div>

      <div className="panel-grid">
        <div className="field">
          <label htmlFor="task-assignee">Assignee</label>
          <select
            id="task-assignee"
            value={draft.assigneeId}
            onChange={(e) => set('assigneeId', e.target.value)}
          >
            <option value="">Nobody</option>
            {!knownAssignee ? <option value={draft.assigneeId}>Former member</option> : null}
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
          {errors.assigneeId ? (
            <p className="field-error" role="alert">
              {errors.assigneeId}
            </p>
          ) : null}
        </div>

        <div className="field">
          <label htmlFor="task-priority">Priority</label>
          <select
            id="task-priority"
            value={draft.priority}
            onChange={(e) => set('priority', e.target.value as Priority)}
          >
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="task-due">Due date</label>
          <input
            id="task-due"
            type="date"
            value={draft.dueDate}
            aria-invalid={errors.dueDate ? true : undefined}
            onChange={(e) => set('dueDate', e.target.value)}
          />
          {errors.dueDate ? (
            <p className="field-error" role="alert">
              {errors.dueDate}
            </p>
          ) : null}
        </div>
      </div>

      <div className="row">
        <button className="button" type="submit" disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </button>
        {saved && !dirty ? (
          <span className="inline-success" role="status">
            Saved.
          </span>
        ) : null}
      </div>
    </form>
  );
}

function LabelPicker({
  slug,
  task,
  labels,
  role,
  archived,
  mayEdit,
  projectId,
  onSaved,
  onLabelCreated,
}: TaskPanelProps & { mayEdit: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState('#6b7280');
  const mayCreate = mayEdit && can(role, 'label.create');

  /** Sends the complete new list: that is how the server wants it. */
  async function saveLabels(labelIds: string[]) {
    const { task: updated } = await taskEditApi.update(slug, projectId, task.id, { labelIds });
    onSaved(updated);
  }

  async function toggle(labelId: string, on: boolean) {
    setBusy(true);
    setError(null);
    try {
      await saveLabels(
        on ? [...task.labelIds, labelId] : task.labelIds.filter((id) => id !== labelId),
      );
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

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
      onLabelCreated(label);
      setName('');
      // The label exists now; put it on this task too
      await saveLabels([...task.labelIds, label.id]);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-section" aria-labelledby="labels-heading">
      <h3 id="labels-heading">Labels</h3>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {labels.length === 0 ? <p className="muted">No labels in this workspace yet.</p> : null}
      <ul className="label-options">
        {labels.map((label) => (
          <li key={label.id}>
            <label className="label-option">
              <input
                type="checkbox"
                checked={task.labelIds.includes(label.id)}
                disabled={!mayEdit || archived || busy}
                onChange={(e) => void toggle(label.id, e.target.checked)}
              />
              <span className="chip chip-label" style={{ background: label.color }}>
                {label.name}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {mayCreate ? (
        <form className="row" onSubmit={(event) => void create(event)} noValidate>
          <input
            aria-label="New label name"
            placeholder="New label"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            type="color"
            aria-label="New label colour"
            value={color}
            onChange={(e) => setColor(e.target.value)}
          />
          <button className="button button-quiet" type="submit" disabled={busy || !name.trim()}>
            Add label
          </button>
        </form>
      ) : null}
    </section>
  );
}
