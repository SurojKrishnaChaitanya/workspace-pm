import { z } from 'zod';
import { MAX_LABELS_PER_TASK } from './label.js';

export const TASK_TITLE_MAX_LENGTH = 200;
export const TASK_DESCRIPTION_MAX_LENGTH = 10_000;
export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

/** A calendar day with no time zone attached ("2026-03-01"), so it means the same day everywhere. */
export const dueDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, 'Not a real date');

const titleSchema = z
  .string()
  .trim()
  .min(1, 'Title is required')
  .max(TASK_TITLE_MAX_LENGTH, `Title must be at most ${TASK_TITLE_MAX_LENGTH} characters`);

const descriptionSchema = z
  .string()
  .trim()
  .max(
    TASK_DESCRIPTION_MAX_LENGTH,
    `Description must be at most ${TASK_DESCRIPTION_MAX_LENGTH} characters`,
  );

const idSchema = z.string().min(1).max(64);

/** Label ids, each at most once. */
const labelIdsSchema = z
  .array(idSchema)
  .max(MAX_LABELS_PER_TASK, `A task can have at most ${MAX_LABELS_PER_TASK} labels`)
  .transform((ids) => [...new Set(ids)]);

export const createTaskSchema = z.object({
  title: titleSchema,
  description: descriptionSchema.default(''),
  /** Left out: the first column of the board. */
  columnId: idSchema.optional(),
  assigneeId: idSchema.nullable().default(null),
  priority: z.enum(PRIORITIES).default('none'),
  dueDate: dueDateSchema.nullable().default(null),
  labelIds: labelIdsSchema.default([]),
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

/** Only the fields sent change; `null` clears the assignee or the due date. */
export const updateTaskSchema = z
  .object({
    title: titleSchema.optional(),
    description: descriptionSchema.optional(),
    assigneeId: idSchema.nullable().optional(),
    priority: z.enum(PRIORITIES).optional(),
    dueDate: dueDateSchema.nullable().optional(),
    labelIds: labelIdsSchema.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'Nothing to update',
  });
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

/**
 * Where a task goes: which column, and next to which task. Give `afterTaskId` ("put it right
 * below this one"), `beforeTaskId` ("right above this one"), or both; give neither for the
 * bottom of the column. The server works out the exact position.
 */
export const moveTaskSchema = z.object({
  columnId: idSchema,
  beforeTaskId: idSchema.optional(),
  afterTaskId: idSchema.optional(),
});
export type MoveTaskInput = z.infer<typeof moveTaskSchema>;

export const listTasksQuerySchema = z.object({
  columnId: idSchema.optional(),
  /** "me", "none" (unassigned), or a user id. */
  assignee: idSchema.optional(),
  priority: z.enum(PRIORITIES).optional(),
  /** Tasks due on or before this day. */
  dueBefore: dueDateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  /** The `nextCursor` of the previous page. */
  after: z.coerce.number().int().min(0).optional(),
  labelId: idSchema.optional(),
});
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;

export interface Task {
  id: string;
  projectId: string;
  /** The task's number within its project: 12 in WEB-12. */
  number: number;
  /** What people call it: WEB-12. */
  ref: string;
  title: string;
  description: string;
  columnId: string;
  /** Orders tasks within a column, lowest first. Only meaningful next to the same column's tasks. */
  position: number;
  assigneeId: string | null;
  priority: Priority;
  dueDate: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  labelIds: string[];
}

export interface TaskResponse {
  task: Task;
}

export interface TaskListResponse {
  tasks: Task[];
  /** Pass as `after` to get the next page; null when this was the last one. */
  nextCursor: number | null;
}
