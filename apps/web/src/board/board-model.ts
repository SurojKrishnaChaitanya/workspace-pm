import type { Column, MoveTaskInput, Task } from '@app/shared';

/** For every column, the ids of its tasks from top to bottom. This is what the board draws. */
export type Lanes = Record<string, string[]>;

/** The droppable id of a column; kept apart from task ids so the two can never be confused. */
export const COLUMN_PREFIX = 'column:';
export const columnDropId = (columnId: string) => `${COLUMN_PREFIX}${columnId}`;

/** Tasks of one column ordered by position; equal positions fall back to the task number. */
const byPosition = (a: Task, b: Task) => a.position - b.position || a.number - b.number;

export function buildLanes(columns: Column[], tasks: Task[]): Lanes {
  const lanes: Lanes = Object.fromEntries(columns.map((column) => [column.id, []]));
  for (const task of [...tasks].sort(byPosition)) {
    // A task in a column we do not know (removed meanwhile) is simply not drawn
    lanes[task.columnId]?.push(task.id);
  }
  return lanes;
}

export function laneOf(lanes: Lanes, taskId: string): string | undefined {
  return Object.keys(lanes).find((columnId) => lanes[columnId]?.includes(taskId));
}

/** What a drag is hovering: a task, or the empty part of a column. */
function targetLane(
  lanes: Lanes,
  overId: string,
): { columnId: string; overTaskId: string | null } | null {
  if (overId.startsWith(COLUMN_PREFIX)) {
    const columnId = overId.slice(COLUMN_PREFIX.length);
    return columnId in lanes ? { columnId, overTaskId: null } : null;
  }
  const columnId = laneOf(lanes, overId);
  return columnId === undefined ? null : { columnId, overTaskId: overId };
}

/**
 * The lanes after dropping `activeId` onto `overId` (a task or a column). Between columns, `below` says
 * the dragged card is past the middle of the hovered card, so it goes after it. Returns the same object when
 * nothing would change, so callers can compare by identity.
 */
export function moveInLanes(lanes: Lanes, activeId: string, overId: string, below = false): Lanes {
  const from = laneOf(lanes, activeId);
  const target = targetLane(lanes, overId);
  if (from === undefined || target === null || overId === activeId) return lanes;

  const source = lanes[from] ?? [];
  const without = (ids: string[]) => ids.filter((id) => id !== activeId);

  if (from === target.columnId) {
    // Inside one column the list has already slid the other cards aside to show the card in the
    // hovered card's slot, so it simply takes that slot (and the bottom when over empty space)
    const newIndex =
      target.overTaskId === null ? source.length - 1 : source.indexOf(target.overTaskId);
    const next = [...without(source)];
    next.splice(newIndex, 0, activeId);
    return next.every((id, i) => id === source[i]) ? lanes : { ...lanes, [from]: next };
  }

  const destination = lanes[target.columnId] ?? [];
  const index =
    target.overTaskId === null
      ? destination.length
      : destination.indexOf(target.overTaskId) + (below ? 1 : 0);
  return {
    ...lanes,
    [from]: without(source),
    [target.columnId]: [...destination.slice(0, index), activeId, ...destination.slice(index)],
  };
}

/** Moves a task to the bottom of another column (the "Move to" menu, no dragging needed). */
export function moveToColumn(lanes: Lanes, taskId: string, columnId: string): Lanes {
  return moveInLanes(lanes, taskId, columnDropId(columnId));
}

/**
 * The request that tells the server where a task now sits: next to the card above it, else the
 * card below it, else just the column (it is alone there).
 */
export function placementFor(lanes: Lanes, taskId: string): MoveTaskInput | null {
  const columnId = laneOf(lanes, taskId);
  if (columnId === undefined) return null;
  const lane = lanes[columnId] ?? [];
  const index = lane.indexOf(taskId);
  const above = lane[index - 1];
  const below = lane[index + 1];
  if (above !== undefined) return { columnId, afterTaskId: above };
  if (below !== undefined) return { columnId, beforeTaskId: below };
  return { columnId };
}

/** True when the card is in a different column or a different spot than before. */
export function hasMoved(before: Lanes, after: Lanes, taskId: string): boolean {
  const from = laneOf(before, taskId);
  const to = laneOf(after, taskId);
  return from !== to || before[from ?? '']?.indexOf(taskId) !== after[to ?? '']?.indexOf(taskId);
}
