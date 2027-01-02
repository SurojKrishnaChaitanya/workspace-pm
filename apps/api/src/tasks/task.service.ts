import {
  DEFAULT_PAGE_SIZE,
  MAX_TASKS_PER_PROJECT,
  can,
  planLimit,
  planLimitMessage,
} from '@app/shared';
import type {
  Action,
  CreateTaskInput,
  ListTasksQuery,
  MoveTaskInput,
  Task,
  TaskListResponse,
  UpdateTaskInput,
} from '@app/shared';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PlanLimitError,
} from '../lib/errors.js';
import type { AuditService } from '../audit/service.js';
import type { CommentStore } from '../comments/store.js';
import type { LabelStore } from '../labels/store.js';
import type { ProjectRecord, ProjectStore } from '../projects/store.js';
import type { Actor } from '../workspaces/actor.js';
import type { WorkspaceStore } from '../workspaces/store.js';
import { BadNeighbourError, POSITION_GAP, planPlacement } from './placement.js';
import type { TaskChanges, TaskRecord, TaskStore } from './store.js';

export interface TaskServiceDeps {
  tasks: TaskStore;
  projects: ProjectStore;
  /** To check that an assignee really belongs to the workspace. */
  members: Pick<WorkspaceStore, 'findMembership'>;
  /** To check that the labels given exist. */
  labels: Pick<LabelStore, 'findByIds'>;
  /** To clear a task's comments when the task is deleted. */
  comments: Pick<CommentStore, 'deleteByTask'>;
  /** Records who did what. Required, so a new service cannot forget it. */
  audit: Pick<AuditService, 'record'>;
}

export type TaskService = ReturnType<typeof createTaskService>;

const ARCHIVED = 'This project is archived. Restore it to make changes';

const toTask = (record: TaskRecord, project: ProjectRecord): Task => ({
  id: record.id,
  projectId: record.projectId,
  number: record.number,
  ref: `${project.key}-${record.number}`,
  title: record.title,
  description: record.description,
  columnId: record.columnId,
  position: record.position,
  assigneeId: record.assigneeId,
  priority: record.priority,
  dueDate: record.dueDate,
  labelIds: record.labelIds,
  createdBy: record.createdBy,
  createdAt: record.createdAt.toISOString(),
  updatedAt: record.updatedAt.toISOString(),
});

function assertCan(actor: Actor, action: Action): void {
  if (!can(actor.role, action)) throw new ForbiddenError();
}

export function createTaskService({
  tasks,
  projects,
  members,
  labels,
  comments,
  audit,
}: TaskServiceDeps) {
  /** The project, or 404. Projects of other workspaces are not found: the store is scoped. */
  async function loadProject(projectId: string): Promise<ProjectRecord> {
    const project = await projects.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');
    return project;
  }

  /** For changes: the project must exist and not be archived. */
  async function loadActiveProject(projectId: string): Promise<ProjectRecord> {
    const project = await loadProject(projectId);
    if (project.archivedAt) throw new ConflictError(ARCHIVED);
    return project;
  }

  async function loadTask(projectId: string, taskId: string): Promise<TaskRecord> {
    const task = await tasks.findById(projectId, taskId);
    if (!task) throw new NotFoundError('Task not found');
    return task;
  }

  async function assertAssignable(actor: Actor, assigneeId: string): Promise<void> {
    const membership = await members.findMembership(actor.workspace.id, assigneeId);
    if (!membership) throw new BadRequestError('That person is not a member of this workspace');
  }

  async function assertLabelsExist(labelIds: string[]): Promise<void> {
    if (labelIds.length === 0) return;
    const found = await labels.findByIds(labelIds);
    if (found.length !== new Set(labelIds).size) {
      throw new BadRequestError('One of those labels does not exist');
    }
  }

  function assertColumnExists(project: ProjectRecord, columnId: string): void {
    if (!project.columns.some((c) => c.id === columnId)) {
      throw new BadRequestError('That column is not on this project board');
    }
  }

  return {
    async list(actor: Actor, projectId: string, query: ListTasksQuery): Promise<TaskListResponse> {
      assertCan(actor, 'task.view');
      const project = await loadProject(projectId);
      const limit = query.limit ?? DEFAULT_PAGE_SIZE;

      let assigneeId: string | null | undefined;
      if (query.assignee === 'me') assigneeId = actor.userId;
      else if (query.assignee === 'none') assigneeId = null;
      else assigneeId = query.assignee;

      // One extra row tells us whether there is a next page without a second query
      const rows = await tasks.list({
        projectId,
        filter: {
          columnId: query.columnId,
          assigneeId,
          priority: query.priority,
          labelId: query.labelId,
          dueBefore: query.dueBefore,
        },
        afterNumber: query.after,
        limit: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        tasks: page.map((record) => toTask(record, project)),
        nextCursor: rows.length > limit && last ? last.number : null,
      };
    },

    async get(actor: Actor, projectId: string, taskId: string): Promise<Task> {
      assertCan(actor, 'task.view');
      const project = await loadProject(projectId);
      return toTask(await loadTask(projectId, taskId), project);
    },

    async create(actor: Actor, projectId: string, input: CreateTaskInput): Promise<Task> {
      assertCan(actor, 'task.create');
      const project = await loadActiveProject(projectId);

      const columnId = input.columnId ?? project.columns[0]?.id;
      if (!columnId) throw new ConflictError('This project has no columns');
      assertColumnExists(project, columnId);
      if (input.assigneeId) await assertAssignable(actor, input.assigneeId);
      await assertLabelsExist(input.labelIds);
      const inProject = await tasks.countInProject(projectId);
      // The hard limit first: no plan can lift it, so asking to upgrade would be wrong
      if (inProject >= MAX_TASKS_PER_PROJECT) {
        throw new ConflictError(`A project can have at most ${MAX_TASKS_PER_PROJECT} tasks`);
      }
      const plan = actor.workspace.plan ?? 'free';
      if (inProject >= planLimit(plan, 'tasksPerProject')) {
        throw new PlanLimitError(planLimitMessage(plan, 'tasksPerProject'));
      }

      // New tasks go to the bottom of their column
      const column = await tasks.listColumn(projectId, columnId);
      const last = column.at(-1);
      const position = last ? last.position + POSITION_GAP : POSITION_GAP;

      const number = await projects.nextTaskNumber(projectId, columnId);
      if (number === null) {
        // Archived or deleted since we looked a moment ago, or the column went away
        await loadActiveProject(projectId);
        throw new ConflictError('This project was changed by someone else. Reload and try again');
      }

      const created = await tasks.create({
        projectId,
        number,
        columnId,
        position,
        title: input.title,
        description: input.description,
        assigneeId: input.assigneeId,
        priority: input.priority,
        dueDate: input.dueDate,
        labelIds: input.labelIds,
        createdBy: actor.userId,
      });

      // A column removed between the number and the insert would leave the task nowhere: the
      // store keeps removals and this check apart, so one of the two always notices the other
      if (!(await projects.columnAccepts(projectId, columnId))) {
        await tasks.delete(projectId, created.id);
        throw new ConflictError('That column was just removed. Reload the board and try again');
      }
      return toTask(created, project);
    },

    async update(
      actor: Actor,
      projectId: string,
      taskId: string,
      input: UpdateTaskInput,
    ): Promise<Task> {
      assertCan(actor, 'task.update');
      const project = await loadActiveProject(projectId);
      const task = await loadTask(projectId, taskId);

      // Only a CHANGE of assignee is checked, so editing a task whose assignee has since left
      // the workspace does not fail
      if (input.assigneeId && input.assigneeId !== task.assigneeId) {
        await assertAssignable(actor, input.assigneeId);
      }

      if (input.labelIds) await assertLabelsExist(input.labelIds);

      const changes: TaskChanges = {};
      for (const key of [
        'title',
        'description',
        'assigneeId',
        'priority',
        'dueDate',
        'labelIds',
      ] as const) {
        if (input[key] !== undefined) Object.assign(changes, { [key]: input[key] });
      }

      const updated = await tasks.update(projectId, taskId, changes);
      if (!updated) throw new NotFoundError('Task not found'); // deleted meanwhile
      return toTask(updated, project);
    },

    async move(
      actor: Actor,
      projectId: string,
      taskId: string,
      input: MoveTaskInput,
    ): Promise<Task> {
      assertCan(actor, 'task.move');
      const project = await loadActiveProject(projectId);
      const before = await loadTask(projectId, taskId);
      assertColumnExists(project, input.columnId);

      if (input.beforeTaskId === taskId || input.afterTaskId === taskId) {
        throw new BadRequestError('A task cannot be placed next to itself');
      }

      // The target column without the task itself, so moving inside a column works too
      const column = (await tasks.listColumn(projectId, input.columnId)).filter(
        (t) => t.id !== taskId,
      );

      let plan;
      try {
        plan = planPlacement(column, input.beforeTaskId, input.afterTaskId);
      } catch (err) {
        if (err instanceof BadNeighbourError) {
          throw new ConflictError(`${err.message}. Reload the board and try again`);
        }
        throw err;
      }

      let position: number;
      if (plan.kind === 'at') {
        position = plan.position;
      } else {
        // Out of room: re-space the whole column, leaving a slot for the moved task
        const order = column.map((t) => t.id);
        order.splice(plan.slot, 0, taskId);
        const spaced = order.map((id, index) => ({
          taskId: id,
          position: (index + 1) * POSITION_GAP,
        }));
        await tasks.setPositions(
          projectId,
          input.columnId,
          spaced.filter((entry) => entry.taskId !== taskId),
        );
        position = (plan.slot + 1) * POSITION_GAP;
      }

      const moved = await tasks.place(projectId, taskId, { columnId: input.columnId, position });
      if (!moved) throw new NotFoundError('Task not found'); // deleted meanwhile

      // Same safeguard as in create: if the column was removed meanwhile, put the task back
      if (!(await projects.columnAccepts(projectId, input.columnId))) {
        await tasks.place(projectId, taskId, {
          columnId: before.columnId,
          position: before.position,
        });
        throw new ConflictError('That column was just removed. Reload the board and try again');
      }
      return toTask(moved, project);
    },

    async remove(actor: Actor, projectId: string, taskId: string): Promise<void> {
      // Members may delete only tasks they created, so the exact answer needs the task. Rule
      // out roles that could never delete before looking anything up.
      if (!can(actor.role, 'task.delete', { own: true })) throw new ForbiddenError();

      const project = await loadActiveProject(projectId);
      const task = await loadTask(projectId, taskId);
      if (!can(actor.role, 'task.delete', { own: task.createdBy === actor.userId })) {
        throw new ForbiddenError();
      }

      await tasks.delete(projectId, taskId); // already gone is fine: the goal is reached
      await comments.deleteByTask(taskId);
      await audit.record(actor, {
        action: 'task.deleted',
        target: { type: 'task', id: task.id, label: task.title },
        details: { project: project.key, number: task.number },
      });
    },
  };
}
