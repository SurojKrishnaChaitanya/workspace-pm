import { randomUUID } from 'node:crypto';
import { requireTenant } from '../tenancy/context.js';
import { ColumnNotEmptyError, KeyTakenError, REMOVAL_MARK_TTL_MS } from '../projects/store.js';
import type { ProjectRecord, ProjectStore } from '../projects/store.js';

/**
 * A ProjectStore that lives in memory. Like the real one it takes the workspace from the
 * request context and fails when there is none, so tests exercise the same isolation rules.
 */
export function createMemoryProjectStore(
  options: { now?: () => number } = {},
): ProjectStore & { expireRemovalMarks(): void } {
  const now = options.now ?? Date.now;
  const projects = new Map<string, ProjectRecord>();
  /** Columns being removed right now, by project (see removeColumn in the ProjectStore). */
  const removals = new Map<string, { columnId: string; since: number }>();
  const beingRemoved = (projectId: string, columnId: string) => {
    const mark = removals.get(projectId);
    return (
      mark !== undefined && mark.columnId === columnId && now() - mark.since < REMOVAL_MARK_TTL_MS
    );
  };

  const copy = (p: ProjectRecord): ProjectRecord => ({
    ...p,
    columns: p.columns.map((c) => ({ ...c })),
  });

  /** Only projects of the current workspace exist, as far as callers can tell. */
  const mine = (id: string): ProjectRecord | undefined => {
    const { tenantId } = requireTenant(); // throws with no workspace, even for an unknown id
    const found = projects.get(id);
    return found && found.tenantId === tenantId ? found : undefined;
  };

  /** Applies a change to an active project of this workspace, or reports null. */
  const editActive = (id: string, change: (p: ProjectRecord) => boolean): ProjectRecord | null => {
    const found = mine(id);
    if (!found || found.archivedAt) return null;
    return change(found) ? copy(found) : null;
  };

  const store: ProjectStore = {
    async create({ key, name, description, columns, createdBy }) {
      const { tenantId } = requireTenant();
      if ([...projects.values()].some((p) => p.tenantId === tenantId && p.key === key)) {
        throw new KeyTakenError();
      }
      const project: ProjectRecord = {
        id: randomUUID(),
        tenantId,
        key,
        name,
        description,
        columns: columns.map((column) => ({ id: randomUUID(), name: column })),
        columnsRev: 0,
        taskCounter: 0,
        archivedAt: null,
        createdBy,
        createdAt: new Date(),
      };
      projects.set(project.id, project);
      return copy(project);
    },

    async list({ archived }) {
      const { tenantId } = requireTenant();
      return [...projects.values()]
        .filter((p) => p.tenantId === tenantId && (p.archivedAt !== null) === archived)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(copy);
    },

    async findById(id) {
      const found = mine(id);
      return found ? copy(found) : null;
    },

    async update(id, changes) {
      return editActive(id, (p) => {
        if (changes.name !== undefined) p.name = changes.name;
        if (changes.description !== undefined) p.description = changes.description;
        return true;
      });
    },

    async setArchived(id, at) {
      const found = mine(id);
      if (!found) return null;
      found.archivedAt = at;
      return copy(found);
    },

    async nextTaskNumber(id, columnId) {
      const found = editActive(id, (p) => {
        if (!p.columns.some((c) => c.id === columnId) || beingRemoved(p.id, columnId)) return false;
        p.taskCounter += 1;
        return true;
      });
      return found ? found.taskCounter : null;
    },

    async columnAccepts(id, columnId) {
      const found = mine(id);
      return !!found && found.columns.some((c) => c.id === columnId) && !beingRemoved(id, columnId);
    },

    async addColumn(id, name, expectedRev) {
      return editActive(id, (p) => {
        if (p.columnsRev !== expectedRev) return false;
        p.columns.push({ id: randomUUID(), name });
        p.columnsRev += 1;
        return true;
      });
    },

    async renameColumn(id, columnId, name, expectedRev) {
      return editActive(id, (p) => {
        if (p.columnsRev !== expectedRev) return false;
        const column = p.columns.find((c) => c.id === columnId);
        if (!column) return false;
        column.name = name;
        p.columnsRev += 1;
        return true;
      });
    },

    async removeColumn(id, columnId, isEmpty = async () => true) {
      const marked = editActive(id, (p) => {
        if (p.columns.length < 2 || !p.columns.some((c) => c.id === columnId)) return false;
        const other = removals.get(p.id);
        if (other && now() - other.since < REMOVAL_MARK_TTL_MS) return false; // one at a time
        removals.set(p.id, { columnId, since: now() });
        return true;
      });
      if (!marked) return null;

      const release = () => {
        if (removals.get(id)?.columnId === columnId) removals.delete(id);
      };
      let empty: boolean;
      try {
        empty = await isEmpty();
      } catch (err) {
        release();
        throw err;
      }
      if (!empty) {
        release();
        throw new ColumnNotEmptyError();
      }

      const found = mine(id);
      if (!found || removals.get(id)?.columnId !== columnId) return null;
      found.columns = found.columns.filter((c) => c.id !== columnId);
      found.columnsRev += 1;
      release();
      return copy(found);
    },

    async reorderColumns(id, columnIds, expectedRev) {
      return editActive(id, (p) => {
        if (p.columnsRev !== expectedRev || columnIds.length !== p.columns.length) return false;
        if (new Set(columnIds).size !== columnIds.length) return false;
        const byId = new Map(p.columns.map((c) => [c.id, c]));
        const reordered = columnIds.map((columnId) => byId.get(columnId));
        if (reordered.some((column) => column === undefined)) return false;
        p.columns = reordered.filter((c): c is NonNullable<typeof c> => c !== undefined);
        p.columnsRev += 1;
        return true;
      });
    },
  };
  return {
    ...store,
    /** Pretends the clock ran on, so marks left behind by a "crash" become stale. */
    expireRemovalMarks() {
      for (const mark of removals.values()) mark.since = now() - REMOVAL_MARK_TTL_MS - 1;
    },
  };
}
