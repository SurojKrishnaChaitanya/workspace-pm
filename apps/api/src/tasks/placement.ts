/** The gap left between neighbouring tasks, so most moves are a single write. */
export const POSITION_GAP = 1000;
/** Below this gap two positions are too close to split again, so the column is re-spaced. */
export const MIN_GAP = 0.001;

/** The neighbour the client named is not in the column (it was moved or deleted meanwhile). */
export class BadNeighbourError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadNeighbourError';
  }
}

export type Placement =
  /** Give the moved task exactly this position; nothing else changes. */
  | { kind: 'at'; position: number }
  /** No room left: re-space the whole column, with the moved task at this slot. */
  | { kind: 'respace'; slot: number };

/**
 * Works out where a task goes in a column.
 *
 * `column` is the column's tasks top to bottom WITHOUT the task being moved. The client names
 * a neighbour or two ("after this one", "before that one", or neither for the bottom); this
 * turns that into a position between the neighbours' positions.
 *
 * Positions are numbers with gaps (1000, 2000, 3000...). A move between two tasks takes the
 * middle (1500), so only one task is written. After many moves into the same spot the middle
 * gets too close to a neighbour, and the whole column is re-spaced instead.
 */
export function planPlacement(
  column: { id: string; position: number }[],
  beforeTaskId?: string,
  afterTaskId?: string,
): Placement {
  const indexOf = (id: string) => {
    const index = column.findIndex((task) => task.id === id);
    if (index === -1) throw new BadNeighbourError('The task you placed it next to has moved');
    return index;
  };

  let slot: number;
  if (afterTaskId !== undefined && beforeTaskId !== undefined) {
    const after = indexOf(afterTaskId);
    if (indexOf(beforeTaskId) <= after) {
      throw new BadNeighbourError('The tasks you placed it between are not in that order');
    }
    slot = after + 1;
  } else if (afterTaskId !== undefined) {
    slot = indexOf(afterTaskId) + 1;
  } else if (beforeTaskId !== undefined) {
    slot = indexOf(beforeTaskId);
  } else {
    slot = column.length;
  }

  const lower = slot > 0 ? (column[slot - 1]?.position ?? null) : null;
  const upper = slot < column.length ? (column[slot]?.position ?? null) : null;

  if (lower === null && upper === null) return { kind: 'at', position: POSITION_GAP };
  if (lower === null) return { kind: 'at', position: (upper ?? 0) - POSITION_GAP };
  if (upper === null) return { kind: 'at', position: lower + POSITION_GAP };
  if (upper - lower < MIN_GAP) return { kind: 'respace', slot };
  return { kind: 'at', position: (lower + upper) / 2 };
}
