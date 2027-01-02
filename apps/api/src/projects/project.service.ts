import {
  DEFAULT_COLUMNS,
  MAX_COLUMNS,
  MAX_PROJECTS_PER_WORKSPACE,
  can,
  planLimit,
  planLimitMessage,
} from '@app/shared';
import type {
  Action,
  CreateColumnInput,
  CreateProjectInput,
  Project,
  UpdateColumnInput,
  UpdateProjectInput,
} from '@app/shared';
import type { AuditService } from '../audit/service.js';
import { ConflictError, ForbiddenError, NotFoundError, PlanLimitError } from '../lib/errors.js';
import type { Actor } from '../workspaces/actor.js';
import { ColumnNotEmptyError, KeyTakenError } from './store.js';
import type { ProjectRecord, ProjectStore } from './store.js';

export interface ProjectServiceDeps {
  store: ProjectStore;
  /** How many tasks sit in a column; a column that still holds tasks cannot be removed. */
  countTasksInColumn: (projectId: string, columnId: string) => Promise<number>;
  /** Records who did what. Required, so a new service cannot forget it. */
  audit: Pick<AuditService, 'record'>;
  now?: () => Date;
}

export type ProjectService = ReturnType<typeof createProjectService>;

const toProject = (record: ProjectRecord): Project => ({
  id: record.id,
  key: record.key,
  name: record.name,
  description: record.description,
  columns: record.columns.map((c) => ({ id: c.id, name: c.name })),
  archivedAt: record.archivedAt ? record.archivedAt.toISOString() : null,
  createdBy: record.createdBy,
  createdAt: record.createdAt.toISOString(),
});

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const ARCHIVED = 'This project is archived. Restore it to make changes';
const RACE = 'This project was changed by someone else. Reload and try again';

function assertCan(actor: Actor, action: Action): void {
  if (!can(actor.role, action)) throw new ForbiddenError();
}

export function createProjectService({
  store,
  countTasksInColumn,
  audit,
  now = () => new Date(),
}: ProjectServiceDeps) {
  const record = (
    actor: Actor,
    action: 'project.created' | 'project.updated' | 'project.archived' | 'project.restored',
    project: ProjectRecord,
    details: Record<string, string | number | boolean | null> = {},
  ) =>
    audit.record(actor, {
      action,
      target: { type: 'project', id: project.id, label: project.name },
      details: { key: project.key, ...details },
    });

  /** The project, or 404. Projects of other workspaces are not found: the store is scoped. */
  async function load(id: string): Promise<ProjectRecord> {
    const found = await store.findById(id);
    if (!found) throw new NotFoundError('Project not found');
    return found;
  }

  /** A change that needs a live (not archived) project. */
  async function loadActive(id: string): Promise<ProjectRecord> {
    const found = await load(id);
    if (found.archivedAt) throw new ConflictError(ARCHIVED);
    return found;
  }

  /** The store said "no": work out whether the project vanished, was archived, or just changed. */
  async function explainMiss(id: string): Promise<never> {
    const now = await load(id); // 404 if it is gone
    throw new ConflictError(now.archivedAt ? ARCHIVED : RACE);
  }

  /**
   * Checks and changes the columns as one step. The store only applies the change while the
   * columns are as we read them; if someone changed them in between we read again and re-check
   * (so two people adding "Review" at once give one column and one "already exists").
   */
  async function changeColumns(
    id: string,
    attempt: (project: ProjectRecord) => Promise<ProjectRecord | null>,
  ): Promise<Project> {
    for (let tries = 0; tries < 5; tries++) {
      const project = await loadActive(id);
      const updated = await attempt(project);
      if (updated) return toProject(updated);
    }
    throw new ConflictError(RACE);
  }

  function columnOf(project: ProjectRecord, columnId: string) {
    const column = project.columns.find((c) => c.id === columnId);
    if (!column) throw new NotFoundError('Column not found');
    return column;
  }

  return {
    async list(actor: Actor, options: { archived: boolean }): Promise<Project[]> {
      assertCan(actor, 'project.view');
      const projects = await store.list(options);
      return projects
        .map(toProject)
        .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
    },

    async get(actor: Actor, id: string): Promise<Project> {
      assertCan(actor, 'project.view');
      return toProject(await load(id));
    },

    async create(actor: Actor, input: CreateProjectInput): Promise<Project> {
      assertCan(actor, 'project.create');
      // A soft limit: two people creating at the same instant could overshoot by one
      const [active, archived] = await Promise.all([
        store.list({ archived: false }),
        store.list({ archived: true }),
      ]);
      // The hard limit first: no plan can lift it, so asking to upgrade would be wrong
      if (active.length + archived.length >= MAX_PROJECTS_PER_WORKSPACE) {
        throw new ConflictError(
          `A workspace can have at most ${MAX_PROJECTS_PER_WORKSPACE} projects, archived ones included`,
        );
      }
      const plan = actor.workspace.plan ?? 'free';
      // Archived projects count: archiving is not a way around the plan
      if (active.length + archived.length >= planLimit(plan, 'projects')) {
        throw new PlanLimitError(planLimitMessage(plan, 'projects'));
      }
      try {
        const created = await store.create({
          key: input.key,
          name: input.name,
          description: input.description,
          columns: [...DEFAULT_COLUMNS],
          createdBy: actor.userId,
        });
        await record(actor, 'project.created', created);
        return toProject(created);
      } catch (err) {
        if (err instanceof KeyTakenError) {
          throw new ConflictError('That key is already used by another project in this workspace');
        }
        throw err;
      }
    },

    async update(actor: Actor, id: string, input: UpdateProjectInput): Promise<Project> {
      assertCan(actor, 'project.update');
      await loadActive(id);
      const updated = await store.update(id, input);
      const project = updated ?? (await explainMiss(id));
      // Which fields were sent, not their values: a description can be long
      await record(actor, 'project.updated', project, { fields: Object.keys(input).join(', ') });
      return toProject(project);
    },

    async archive(actor: Actor, id: string): Promise<Project> {
      assertCan(actor, 'project.archive');
      await load(id);
      const project = (await store.setArchived(id, now())) ?? (await explainMiss(id));
      await record(actor, 'project.archived', project);
      return toProject(project);
    },

    async restore(actor: Actor, id: string): Promise<Project> {
      assertCan(actor, 'project.archive');
      await load(id);
      const project = (await store.setArchived(id, null)) ?? (await explainMiss(id));
      await record(actor, 'project.restored', project);
      return toProject(project);
    },

    async addColumn(actor: Actor, id: string, input: CreateColumnInput): Promise<Project> {
      assertCan(actor, 'column.manage');
      return changeColumns(id, async (project) => {
        if (project.columns.length >= MAX_COLUMNS) {
          throw new ConflictError(`A board can have at most ${MAX_COLUMNS} columns`);
        }
        if (project.columns.some((c) => sameName(c.name, input.name))) {
          throw new ConflictError('A column with that name already exists');
        }
        return store.addColumn(id, input.name, project.columnsRev);
      });
    },

    async renameColumn(
      actor: Actor,
      id: string,
      columnId: string,
      input: UpdateColumnInput,
    ): Promise<Project> {
      assertCan(actor, 'column.manage');
      return changeColumns(id, async (project) => {
        columnOf(project, columnId);
        if (project.columns.some((c) => c.id !== columnId && sameName(c.name, input.name))) {
          throw new ConflictError('A column with that name already exists');
        }
        return store.renameColumn(id, columnId, input.name, project.columnsRev);
      });
    },

    async removeColumn(actor: Actor, id: string, columnId: string): Promise<Project> {
      assertCan(actor, 'column.manage');
      const project = await loadActive(id);
      const column = columnOf(project, columnId);
      if (project.columns.length < 2) {
        throw new ConflictError('A board needs at least one column');
      }
      // The store marks the column, then asks us; that order is what keeps a task from slipping in
      let tasks = 0;
      try {
        const updated = await store.removeColumn(id, columnId, async () => {
          tasks = await countTasksInColumn(id, columnId);
          return tasks === 0;
        });
        const result = updated ?? (await explainMiss(id));
        await audit.record(actor, {
          action: 'project.column_removed',
          target: { type: 'project', id: result.id, label: result.name },
          details: { key: result.key, column: column.name },
        });
        return toProject(result);
      } catch (err) {
        if (err instanceof ColumnNotEmptyError) {
          throw new ConflictError(
            `This column still has ${tasks} ${tasks === 1 ? 'task' : 'tasks'}. Move or delete them first`,
          );
        }
        throw err;
      }
    },

    async reorderColumns(actor: Actor, id: string, columnIds: string[]): Promise<Project> {
      assertCan(actor, 'column.manage');
      const project = await loadActive(id);

      const known = new Set(project.columns.map((c) => c.id));
      const exact =
        columnIds.length === known.size &&
        new Set(columnIds).size === columnIds.length &&
        columnIds.every((columnId) => known.has(columnId));
      if (!exact) {
        throw new ConflictError(
          'The list must contain every column exactly once. Reload and retry',
        );
      }

      const updated = await store.reorderColumns(id, columnIds, project.columnsRev);
      return toProject(updated ?? (await explainMiss(id)));
    },
  };
}
