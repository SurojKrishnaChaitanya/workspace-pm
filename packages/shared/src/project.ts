import { z } from 'zod';

export const PROJECT_NAME_MAX_LENGTH = 80;
export const PROJECT_DESCRIPTION_MAX_LENGTH = 2000;
export const COLUMN_NAME_MAX_LENGTH = 40;
/** A board with more columns than this is unreadable; also stops a runaway client. */
export const MAX_COLUMNS = 12;
/** Every new project starts with these, in this order. */
export const DEFAULT_COLUMNS = ['To do', 'In progress', 'Done'] as const;

/** Short code shown in front of task numbers (WEB-12). Typed in any case, stored in capitals. */
export const projectKeySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'Key must be 2 to 6 letters or digits, starting with a letter');

const projectNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(PROJECT_NAME_MAX_LENGTH, `Name must be at most ${PROJECT_NAME_MAX_LENGTH} characters`);

const projectDescriptionSchema = z
  .string()
  .trim()
  .max(
    PROJECT_DESCRIPTION_MAX_LENGTH,
    `Description must be at most ${PROJECT_DESCRIPTION_MAX_LENGTH} characters`,
  );

export const createProjectSchema = z.object({
  name: projectNameSchema,
  key: projectKeySchema,
  description: projectDescriptionSchema.default(''),
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

/** The key is fixed once the project exists, because task numbers (WEB-12) are built from it. */
export const updateProjectSchema = z
  .object({
    name: projectNameSchema.optional(),
    description: projectDescriptionSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.description !== undefined, {
    message: 'Nothing to update',
  });
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

const columnNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(COLUMN_NAME_MAX_LENGTH, `Name must be at most ${COLUMN_NAME_MAX_LENGTH} characters`);

export const createColumnSchema = z.object({ name: columnNameSchema });
export type CreateColumnInput = z.infer<typeof createColumnSchema>;

export const updateColumnSchema = z.object({ name: columnNameSchema });
export type UpdateColumnInput = z.infer<typeof updateColumnSchema>;

/** Every column id, in the new order. */
export const reorderColumnsSchema = z.object({
  columnIds: z.array(z.string().min(1)).min(1).max(MAX_COLUMNS),
});
export type ReorderColumnsInput = z.infer<typeof reorderColumnsSchema>;

export const listProjectsQuerySchema = z.object({
  archived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

export interface Column {
  id: string;
  name: string;
}

export interface Project {
  id: string;
  key: string;
  name: string;
  description: string;
  /** In display order, left to right. */
  columns: Column[];
  archivedAt: string | null;
  /** The user who created it (see the member list for their name). */
  createdBy: string;
  createdAt: string;
}

export interface ProjectResponse {
  project: Project;
}

export interface ProjectListResponse {
  projects: Project[];
}
