import type { Label, Member, Project, Role, Task } from '@app/shared';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { Announcements, DragEndEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { taskApi } from '../api/endpoints';
import { Notice } from '../components/Notice';
import { AddTaskForm } from './AddTaskForm';
import { TaskCard, TaskCardBody } from './TaskCard';
import { TaskPanel } from './TaskPanel';
import {
  buildLanes,
  columnDropId,
  hasMoved,
  laneOf,
  moveInLanes,
  moveToColumn,
  placementFor,
} from './board-model';
import type { Lanes } from './board-model';
import './board.css';

interface BoardProps {
  slug: string;
  project: Project;
  /**
   * The tasks as the server last had them. When this changes (someone else changed something)
   * the board takes the new version over, as soon as nothing is being dragged or saved here.
   */
  initialTasks: Task[];
  /** When `initialTasks` was fetched. Used to not step back over something done here since. */
  freshAt: number;
  labels: Label[];
  members: Member[];
  /** May add tasks and move them (an editor role, in a project that is not archived). */
  canEdit: boolean;
  role: Role;
  userId: string;
  /** The task whose detail is open, from the address; null when none is. */
  selectedTaskId: string | null;
}

export function Board({
  slug,
  project,
  initialTasks,
  freshAt,
  labels: initialLabels,
  members,
  canEdit,
  role,
  userId,
  selectedTaskId,
}: BoardProps) {
  const navigate = useNavigate();
  const boardHref = `/w/${encodeURIComponent(slug)}/projects/${encodeURIComponent(project.id)}`;
  const taskHref = (taskId: string) => `${boardHref}/tasks/${encodeURIComponent(taskId)}`;
  const [labels, setLabels] = useState(initialLabels);
  const [tasks, setTasks] = useState(() => new Map(initialTasks.map((t) => [t.id, t])));
  const [lanes, setLanes] = useState<Lanes>(() => buildLanes(project.columns, initialTasks));
  const [activeId, setActiveId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Where everything was when the drag began: what to go back to if it is cancelled or fails
  const before = useRef<Lanes>(lanes);
  // A ref, not just state: two quick drops must not both pass the "not saving" check
  const busy = useRef(false);

  // Live refresh: new server data replaces what is shown, but never in the middle of a drag or
  // a save, and never data older than something done on this screen (it would flick the card back)
  const shown = useRef({ tasks: initialTasks, labels: initialLabels });
  const lastLocalChange = useRef(0);
  const idle = activeId === null && !saving;
  useEffect(() => {
    if (!idle) return;
    if (shown.current.tasks === initialTasks && shown.current.labels === initialLabels) return;
    if (freshAt < lastLocalChange.current) return;
    shown.current = { tasks: initialTasks, labels: initialLabels };
    setTasks(new Map(initialTasks.map((t) => [t.id, t])));
    setLanes(buildLanes(project.columns, initialTasks));
    setLabels(initialLabels);
  }, [idle, initialTasks, initialLabels, freshAt, project.columns]);

  const labelsById = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const membersById = useMemo(() => new Map(members.map((m) => [m.userId, m])), [members]);

  const sensors = useSensors(
    // A few pixels of movement first, so a plain click on a card is not a drag
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  /** Shows the new order at once, tells the server, and puts things back if the server says no. */
  async function commit(taskId: string, next: Lanes, previous: Lanes) {
    const placement = placementFor(next, taskId);
    if (!placement || !hasMoved(previous, next, taskId)) {
      setLanes(previous);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError(null);
    setLanes(next);
    try {
      const { task } = await taskApi.move(slug, project.id, taskId, placement);
      setTasks((current) => new Map(current).set(task.id, task));
    } catch (failure) {
      setLanes(previous);
      setError(
        failure instanceof ApiError
          ? failure.message
          : 'Could not move the task. Please try again.',
      );
    } finally {
      busy.current = false;
      lastLocalChange.current = Date.now();
      setSaving(false);
    }
  }

  function handleMoveTo(taskId: string, columnId: string) {
    if (busy.current) return;
    void commit(taskId, moveToColumn(lanes, taskId, columnId), lanes);
  }

  /** Is the dragged card past the middle of the card it hovers? Then it goes below it. */
  function isBelow(event: DragOverEvent | DragEndEvent): boolean {
    const dragged = event.active.rect.current.translated;
    const over = event.over?.rect;
    return Boolean(dragged && over && dragged.top > over.top + over.height / 2);
  }

  function handleDragStart(event: DragStartEvent) {
    before.current = lanes;
    setActiveId(String(event.active.id));
    setError(null);
  }

  function handleDragOver(event: DragOverEvent) {
    const { active, over } = event;
    if (!over) return;
    const activeTask = String(active.id);
    const overId = String(over.id);
    // Moving between columns is shown while dragging; reordering inside one is drawn by the list
    setLanes((current) => {
      const overLane = overId.startsWith('column:') ? overId.slice(7) : laneOf(current, overId);
      return overLane !== undefined && overLane !== laneOf(current, activeTask)
        ? moveInLanes(current, activeTask, overId, isBelow(event))
        : current;
    });
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    const { active, over } = event;
    const taskId = String(active.id);
    const start = before.current;
    if (!over) {
      setLanes(start);
      return;
    }
    const final = moveInLanes(lanes, taskId, String(over.id), isBelow(event));
    void commit(taskId, final, start);
  }

  /** What screen readers hear while dragging: "WEB-3", not an internal id. */
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${tasks.get(String(active.id))?.ref ?? 'task'}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `${tasks.get(String(active.id))?.ref ?? 'Task'} is over ${nameOf(String(over.id))}.`
        : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? `Dropped ${tasks.get(String(active.id))?.ref ?? 'task'} on ${nameOf(String(over.id))}.`
        : 'Dropped outside the board.',
    onDragCancel: ({ active }) =>
      `Moving ${tasks.get(String(active.id))?.ref ?? 'task'} was cancelled.`,
  };
  function nameOf(id: string): string {
    if (id.startsWith('column:')) {
      return project.columns.find((c) => c.id === id.slice(7))?.name ?? 'a column';
    }
    return tasks.get(id)?.ref ?? 'a task';
  }

  const activeTask = activeId ? tasks.get(activeId) : undefined;
  const selectedTask = selectedTaskId ? tasks.get(selectedTaskId) : undefined;
  const canMove = canEdit && !saving;

  return (
    <>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        accessibility={{ announcements }}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={() => {
          setActiveId(null);
          setLanes(before.current);
        }}
      >
        <div className="board">
          {project.columns.map((column) => (
            <Lane
              key={column.id}
              columnId={column.id}
              name={column.name}
              taskIds={lanes[column.id] ?? []}
              cards={(lanes[column.id] ?? []).flatMap((id) => {
                const task = tasks.get(id);
                return task
                  ? [
                      <TaskCard
                        key={id}
                        task={{ ...task, columnId: column.id }}
                        labels={labelsById}
                        members={membersById}
                        columns={project.columns}
                        canMove={canMove}
                        onMoveTo={handleMoveTo}
                        taskHref={taskHref}
                      />,
                    ]
                  : [];
              })}
              footer={
                canEdit ? (
                  <AddTaskForm
                    slug={slug}
                    projectId={project.id}
                    columnId={column.id}
                    columnName={column.name}
                    onCreated={(task) => {
                      lastLocalChange.current = Date.now();
                      setTasks((current) => new Map(current).set(task.id, task));
                      setLanes((current) => ({
                        ...current,
                        [task.columnId]: [...(current[task.columnId] ?? []), task.id],
                      }));
                    }}
                  />
                ) : null
              }
            />
          ))}
        </div>
        <DragOverlay>
          {activeTask ? (
            <div className="card-task card-task-overlay">
              <TaskCardBody task={activeTask} labels={labelsById} members={membersById} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      {selectedTaskId !== null ? (
        selectedTask ? (
          <TaskPanel
            slug={slug}
            projectId={project.id}
            task={selectedTask}
            columns={project.columns}
            labels={labels}
            members={members}
            role={role}
            userId={userId}
            archived={project.archivedAt !== null}
            closeHref={boardHref}
            onSaved={(task) => {
              lastLocalChange.current = Date.now();
              setTasks((current) => new Map(current).set(task.id, task));
            }}
            onLabelCreated={(label) =>
              setLabels((current) =>
                [...current, label].sort((a, b) => a.name.localeCompare(b.name)),
              )
            }
            onDeleted={(taskId) => {
              lastLocalChange.current = Date.now();
              setTasks((current) => {
                const next = new Map(current);
                next.delete(taskId);
                return next;
              });
              setLanes((current) =>
                Object.fromEntries(
                  Object.entries(current).map(([column, ids]) => [
                    column,
                    ids.filter((id) => id !== taskId),
                  ]),
                ),
              );
              void navigate(boardHref);
            }}
          />
        ) : (
          <aside className="panel" role="dialog" aria-label="Task not found">
            <h2>Task not found</h2>
            <p className="muted">It may have been deleted.</p>
            <Link to={boardHref}>Back to the board</Link>
          </aside>
        )
      ) : null}
    </>
  );
}

function Lane({
  columnId,
  name,
  taskIds,
  cards,
  footer,
}: {
  columnId: string;
  name: string;
  taskIds: string[];
  cards: ReactNode;
  footer: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: columnDropId(columnId) });
  return (
    <section ref={setNodeRef} className={`lane${isOver ? ' lane-over' : ''}`} aria-label={name}>
      <h2 className="lane-head">
        {name} <span className="lane-count">{taskIds.length}</span>
      </h2>
      <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
        <ul className="lane-cards">{cards}</ul>
      </SortableContext>
      {footer}
    </section>
  );
}
