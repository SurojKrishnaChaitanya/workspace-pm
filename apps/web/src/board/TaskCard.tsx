import type { Column, Label, Member, Task } from '@app/shared';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Link } from 'react-router-dom';

interface CardProps {
  task: Task;
  /** Where the title leads (the task's detail); the copy shown while dragging has none. */
  href?: string;
  labels: Map<string, Label>;
  members: Map<string, Member>;
}

/** What a card shows. Used both in the column and, as a copy, under the pointer while dragging. */
export function TaskCardBody({ task, href, labels, members }: CardProps) {
  const assignee = task.assigneeId ? members.get(task.assigneeId) : undefined;
  // A label deleted a moment ago can still be on the task; it is simply not shown
  const shown = task.labelIds.flatMap((id) => labels.get(id) ?? []);

  return (
    <>
      <p className="card-title">{href ? <Link to={href}>{task.title}</Link> : task.title}</p>
      {shown.length > 0 || task.priority !== 'none' || task.dueDate || assignee ? (
        <div className="card-meta">
          {shown.map((label) => (
            <span key={label.id} className="chip chip-label" style={{ background: label.color }}>
              {label.name}
            </span>
          ))}
          {task.priority !== 'none' ? (
            <span className={`chip chip-priority-${task.priority}`}>{task.priority}</span>
          ) : null}
          {task.dueDate ? <span>Due {task.dueDate}</span> : null}
          {assignee ? <span title={assignee.email}>{assignee.name}</span> : null}
        </div>
      ) : null}
    </>
  );
}

interface SortableCardProps extends CardProps {
  columns: Column[];
  /** Dragging and moving are switched off for viewers, archived projects, and while saving. */
  canMove: boolean;
  onMoveTo: (taskId: string, columnId: string) => void;
  taskHref: (taskId: string) => string;
}

export function TaskCard({
  task,
  labels,
  members,
  columns,
  canMove,
  onMoveTo,
  taskHref,
}: SortableCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task.id, disabled: !canMove });

  return (
    <li
      ref={setNodeRef}
      className={`card-task${isDragging ? ' card-task-dragging' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <div className="card-top">
        <span className="card-ref">{task.ref}</span>
        {canMove ? (
          <button
            type="button"
            ref={setActivatorNodeRef}
            className="drag-handle"
            aria-label={`Drag ${task.ref}`}
            {...attributes}
            {...listeners}
          >
            ⠿
          </button>
        ) : null}
      </div>
      <TaskCardBody task={task} href={taskHref(task.id)} labels={labels} members={members} />
      {canMove ? (
        // The same move without dragging: for keyboards, touch screens and anyone who prefers it
        <select
          className="card-move"
          aria-label={`Move ${task.ref} to column`}
          value={task.columnId}
          onChange={(event) => onMoveTo(task.id, event.target.value)}
        >
          {columns.map((column) => (
            <option key={column.id} value={column.id}>
              {column.name}
            </option>
          ))}
        </select>
      ) : null}
    </li>
  );
}
