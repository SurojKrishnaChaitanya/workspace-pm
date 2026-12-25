import { randomUUID } from 'node:crypto';
import { requireTenant } from '../tenancy/context.js';
import type { TaskFilter, TaskRecord, TaskStore } from '../tasks/store.js';

/**
 * A TaskStore that lives in memory. Like the real one it takes the workspace from the request
 * context and fails when there is none, and every method is limited to one project.
 */
export function createMemoryTaskStore(): TaskStore {
  const tasks = new Map<string, TaskRecord>();
  const copy = (t: TaskRecord): TaskRecord => ({ ...t });

  const inProject = (projectId: string): TaskRecord[] => {
    const { tenantId } = requireTenant(); // throws with no workspace, whatever is asked
    return [...tasks.values()].filter((t) => t.tenantId === tenantId && t.projectId === projectId);
  };
  const mine = (projectId: string, taskId: string) =>
    inProject(projectId).find((t) => t.id === taskId);

  const matches = (t: TaskRecord, f: TaskFilter) =>
    (f.columnId === undefined || t.columnId === f.columnId) &&
    (f.assigneeId === undefined || t.assigneeId === f.assigneeId) &&
    (f.priority === undefined || t.priority === f.priority) &&
    (f.labelId === undefined || t.labelIds.includes(f.labelId)) &&
    (f.dueBefore === undefined || (t.dueDate !== null && t.dueDate <= f.dueBefore));

  const byPosition = (a: TaskRecord, b: TaskRecord) =>
    a.position - b.position || a.number - b.number;

  return {
    async create(input) {
      const { tenantId } = requireTenant();
      if (inProject(input.projectId).some((t) => t.number === input.number)) {
        throw new Error('Duplicate task number'); // the real database has a unique index
      }
      const now = new Date();
      const task: TaskRecord = {
        id: randomUUID(),
        tenantId,
        ...input,
        createdAt: now,
        updatedAt: now,
      };
      tasks.set(task.id, task);
      return copy(task);
    },

    async findById(projectId, taskId) {
      const found = mine(projectId, taskId);
      return found ? copy(found) : null;
    },

    async list({ projectId, filter, afterNumber, limit }) {
      return inProject(projectId)
        .filter((t) => matches(t, filter) && (afterNumber === undefined || t.number > afterNumber))
        .sort((a, b) => a.number - b.number)
        .slice(0, limit)
        .map(copy);
    },

    async listColumn(projectId, columnId) {
      return inProject(projectId)
        .filter((t) => t.columnId === columnId)
        .sort(byPosition)
        .map(copy);
    },

    async countInColumn(projectId, columnId) {
      return inProject(projectId).filter((t) => t.columnId === columnId).length;
    },

    async countInProject(projectId) {
      return inProject(projectId).length;
    },

    async update(projectId, taskId, changes) {
      const found = mine(projectId, taskId);
      if (!found) return null;
      Object.assign(found, changes, { updatedAt: new Date() });
      return copy(found);
    },

    async place(projectId, taskId, placement) {
      const found = mine(projectId, taskId);
      if (!found) return null;
      Object.assign(found, placement, { updatedAt: new Date() });
      return copy(found);
    },

    async setPositions(projectId, columnId, positions) {
      for (const { taskId, position } of positions) {
        const found = mine(projectId, taskId);
        if (found && found.columnId === columnId) found.position = position;
      }
    },

    async delete(projectId, taskId) {
      const found = mine(projectId, taskId);
      return found ? tasks.delete(found.id) : false;
    },

    async removeLabelFromAll(labelId) {
      const { tenantId } = requireTenant();
      for (const task of tasks.values()) {
        if (task.tenantId === tenantId)
          task.labelIds = task.labelIds.filter((id) => id !== labelId);
      }
    },
  };
}
