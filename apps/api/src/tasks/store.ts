import type { Priority } from '@app/shared';

export interface TaskRecord {
  id: string;
  tenantId: string;
  projectId: string;
  /** 12 in WEB-12. Unique within the project, never reused. */
  number: number;
  title: string;
  description: string;
  columnId: string;
  position: number;
  assigneeId: string | null;
  priority: Priority;
  /** YYYY-MM-DD */
  dueDate: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  labelIds: string[];
}

export interface TaskFilter {
  columnId?: string;
  /** A user id, or null for "unassigned". Left out: anyone. */
  assigneeId?: string | null;
  priority?: Priority;
  /** Due on or before this day (YYYY-MM-DD). Tasks with no due date never match. */
  dueBefore?: string;
  labelId?: string;
}

export interface TaskChanges {
  title?: string;
  description?: string;
  assigneeId?: string | null;
  priority?: Priority;
  dueDate?: string | null;
  labelIds?: string[];
}

/**
 * Where tasks are kept.
 *
 * Like ProjectStore, no method takes a workspace id: it comes from the request context, and
 * with none in scope every method throws. Every method is also limited to one project, so a
 * task id from a different project (or workspace) is simply not found.
 */
export interface TaskStore {
  create(input: {
    projectId: string;
    number: number;
    columnId: string;
    position: number;
    title: string;
    description: string;
    assigneeId: string | null;
    priority: Priority;
    dueDate: string | null;
    createdBy: string;
    labelIds: string[];
  }): Promise<TaskRecord>;

  findById(projectId: string, taskId: string): Promise<TaskRecord | null>;

  /** In task-number order. `afterNumber` skips everything up to and including that number. */
  list(options: {
    projectId: string;
    filter: TaskFilter;
    afterNumber?: number;
    limit: number;
  }): Promise<TaskRecord[]>;

  /** Everything in one column, top to bottom (position, then number). */
  listColumn(projectId: string, columnId: string): Promise<TaskRecord[]>;

  countInColumn(projectId: string, columnId: string): Promise<number>;
  countInProject(projectId: string): Promise<number>;

  update(projectId: string, taskId: string, changes: TaskChanges): Promise<TaskRecord | null>;

  /** Puts a task in a column at a position. */
  place(
    projectId: string,
    taskId: string,
    placement: { columnId: string; position: number },
  ): Promise<TaskRecord | null>;

  /** Gives several tasks of one column new positions (used to re-space a crowded column). */
  setPositions(
    projectId: string,
    columnId: string,
    positions: { taskId: string; position: number }[],
  ): Promise<void>;

  /** True if a task was deleted. */
  delete(projectId: string, taskId: string): Promise<boolean>;

  /** Takes a deleted label off every task in the workspace that carries it. */
  removeLabelFromAll(labelId: string): Promise<void>;
}
