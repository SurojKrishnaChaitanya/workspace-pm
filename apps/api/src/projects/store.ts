export interface ColumnRecord {
  id: string;
  name: string;
}

export interface ProjectRecord {
  id: string;
  tenantId: string;
  key: string;
  name: string;
  description: string;
  /** In display order. */
  columns: ColumnRecord[];
  /** Goes up whenever columns are added, removed or reordered; lets a reorder detect a race. */
  columnsRev: number;
  /** The number of the project's latest task (0 before any). */
  taskCounter: number;
  archivedAt: Date | null;
  createdBy: string;
  createdAt: Date;
}

/** Another project in this workspace already uses the key. */
export class KeyTakenError extends Error {
  constructor() {
    super('Project key already in use');
    this.name = 'KeyTakenError';
  }
}

/** The column still has tasks, so it cannot be removed. */
export class ColumnNotEmptyError extends Error {
  constructor() {
    super('Column still has tasks');
    this.name = 'ColumnNotEmptyError';
  }
}

/**
 * While a column is being removed it is marked, so no task can slip into it. A mark older than
 * this is ignored: a crash half-way must not leave a column unusable forever.
 */
export const REMOVAL_MARK_TTL_MS = 30_000;

/**
 * Where projects are kept.
 *
 * Projects belong to a workspace, so NO method takes a workspace id: the workspace comes from
 * the request context (set by resolve-tenant), exactly like the Mongoose tenant plugin does.
 * Called with no workspace in scope, every method throws. A project of another workspace is
 * simply not there: lookups return null.
 *
 * Changes that must not clobber each other are "compare and set": they only apply while the
 * project is still in the state the caller saw, and return null otherwise. `null` therefore
 * means "no such project, or it is archived, or it changed under you"; the service works out which.
 */
export interface ProjectStore {
  /** The columns are the names to start with, in order. Throws KeyTakenError. */
  create(input: {
    key: string;
    name: string;
    description: string;
    columns: string[];
    createdBy: string;
  }): Promise<ProjectRecord>;

  /** Active projects, or the archived ones, oldest first. */
  list(options: { archived: boolean }): Promise<ProjectRecord[]>;

  findById(id: string): Promise<ProjectRecord | null>;

  /** Only while the project is not archived. */
  update(
    id: string,
    changes: { name?: string; description?: string },
  ): Promise<ProjectRecord | null>;

  /** Archive (`at` is the time) or restore (null). Always allowed, and harmless to repeat. */
  setArchived(id: string, at: Date | null): Promise<ProjectRecord | null>;

  /** Applies only while `columnsRev` still matches what the caller saw (two people adding at once). */
  addColumn(id: string, name: string, expectedRev: number): Promise<ProjectRecord | null>;

  /** Like addColumn: only while `columnsRev` matches, and it counts as a change of the columns. */
  renameColumn(
    id: string,
    columnId: string,
    name: string,
    expectedRev: number,
  ): Promise<ProjectRecord | null>;

  /**
   * Hands out the next task number of an active project (1, 2, 3...). Atomic: two tasks
   * created at the same moment can never get the same number. Null if the project does not
   * exist or is archived, or if the column is gone or is being removed right now. A number is
   * never reused, even if the task creation then fails.
   */
  nextTaskNumber(id: string, columnId: string): Promise<number | null>;

  /**
   * True while tasks may still be put in this column: it exists and is not being removed. Asked
   * AFTER a task was written, to catch a column that disappeared in between (the task is then
   * taken back out). Archived projects do not matter here.
   */
  columnAccepts(id: string, columnId: string): Promise<boolean>;

  /**
   * Never removes the last column. The column is marked first, then `isEmpty` is asked (after the
   * mark, so a task written earlier is seen and later ones are refused), then it is removed.
   * Throws ColumnNotEmptyError when `isEmpty` says no; the mark is always taken off again.
   * Null if the project or column is not there, is the last one, or is already being removed.
   */
  removeColumn(
    id: string,
    columnId: string,
    isEmpty?: () => Promise<boolean>,
  ): Promise<ProjectRecord | null>;

  /** `columnIds` must be exactly the project's columns; applies only while `columnsRev` matches. */
  reorderColumns(
    id: string,
    columnIds: string[],
    expectedRev: number,
  ): Promise<ProjectRecord | null>;
}
