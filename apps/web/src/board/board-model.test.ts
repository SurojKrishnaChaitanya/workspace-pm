import type { Column, Task } from '@app/shared';
import { describe, expect, it } from 'vitest';
import {
  buildLanes,
  columnDropId,
  hasMoved,
  laneOf,
  moveInLanes,
  moveToColumn,
  placementFor,
} from './board-model';
import type { Lanes } from './board-model';

const columns: Column[] = [
  { id: 'todo', name: 'To do' },
  { id: 'doing', name: 'In progress' },
  { id: 'done', name: 'Done' },
];

const task = (id: string, columnId: string, position: number, number = 1): Task => ({
  id,
  columnId,
  position,
  number,
  projectId: 'p',
  ref: `WEB-${number}`,
  title: id,
  description: '',
  assigneeId: null,
  priority: 'none',
  dueDate: null,
  labelIds: [],
  createdBy: 'u',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

const lanes = (): Lanes => ({ todo: ['a', 'b', 'c'], doing: ['d'], done: [] });

describe('buildLanes', () => {
  it('puts each task in its column, ordered by position', () => {
    const result = buildLanes(columns, [
      task('c', 'todo', 3000),
      task('a', 'todo', 1000),
      task('b', 'todo', 2000),
      task('d', 'doing', 500),
    ]);
    expect(result).toEqual({ todo: ['a', 'b', 'c'], doing: ['d'], done: [] });
  });

  it('breaks ties by task number', () => {
    const result = buildLanes(columns, [task('x', 'todo', 1000, 7), task('y', 'todo', 1000, 3)]);
    expect(result.todo).toEqual(['y', 'x']);
  });

  it('leaves out tasks whose column no longer exists, and keeps empty columns', () => {
    const result = buildLanes(columns, [task('lost', 'gone', 1000)]);
    expect(result).toEqual({ todo: [], doing: [], done: [] });
  });
});

describe('moveInLanes', () => {
  it('takes the slot of the card it is dropped on, in either direction', () => {
    expect(moveInLanes(lanes(), 'c', 'a').todo).toEqual(['c', 'a', 'b']);
    expect(moveInLanes(lanes(), 'a', 'c').todo).toEqual(['b', 'c', 'a']);
    expect(moveInLanes(lanes(), 'a', 'b').todo).toEqual(['b', 'a', 'c']);
  });

  it('goes to the bottom when dropped on the empty part of its own column', () => {
    expect(moveInLanes(lanes(), 'a', columnDropId('todo')).todo).toEqual(['b', 'c', 'a']);
    expect(moveInLanes(lanes(), 'c', columnDropId('todo'))).toEqual(lanes());
  });

  it('returns the very same object when nothing changes', () => {
    const start = lanes();
    expect(moveInLanes(start, 'a', 'a')).toBe(start);
    expect(moveInLanes(start, 'b', 'a')).not.toBe(start);
    expect(moveInLanes(start, 'c', columnDropId('todo'))).toBe(start); // already at the bottom
    expect(moveInLanes(start, 'ghost', 'a')).toBe(start);
    expect(moveInLanes(start, 'a', 'ghost')).toBe(start);
    expect(moveInLanes(start, 'a', columnDropId('nowhere'))).toBe(start);
  });

  it('moves a card into another column, above or below the hovered card', () => {
    expect(moveInLanes(lanes(), 'b', 'd')).toEqual({
      todo: ['a', 'c'],
      doing: ['b', 'd'],
      done: [],
    });
    expect(moveInLanes(lanes(), 'b', 'd', true)).toEqual({
      todo: ['a', 'c'],
      doing: ['d', 'b'],
      done: [],
    });
  });

  it('drops onto an empty column, or the empty part of a column, at the bottom', () => {
    expect(moveInLanes(lanes(), 'a', columnDropId('done')).done).toEqual(['a']);
    expect(moveInLanes(lanes(), 'a', columnDropId('doing')).doing).toEqual(['d', 'a']);
    expect(moveInLanes(lanes(), 'a', columnDropId('todo')).todo).toEqual(['b', 'c', 'a']);
  });

  it('never changes the lanes it was given', () => {
    const start = lanes();
    moveInLanes(start, 'a', 'd');
    expect(start).toEqual(lanes());
  });

  it('keeps every card exactly once', () => {
    const result = moveInLanes(moveInLanes(lanes(), 'a', 'd'), 'c', columnDropId('done'));
    expect(Object.values(result).flat().sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('moveToColumn', () => {
  it('sends the card to the bottom of that column', () => {
    expect(moveToColumn(lanes(), 'a', 'doing')).toEqual({
      todo: ['b', 'c'],
      doing: ['d', 'a'],
      done: [],
    });
  });
});

describe('placementFor', () => {
  it('asks to go after the card above', () => {
    expect(placementFor({ todo: ['a', 'b', 'c'], doing: [], done: [] }, 'c')).toEqual({
      columnId: 'todo',
      afterTaskId: 'b',
    });
    expect(placementFor({ todo: ['a', 'b', 'c'], doing: [], done: [] }, 'b')).toEqual({
      columnId: 'todo',
      afterTaskId: 'a',
    });
  });

  it('asks to go before the card below when it is on top', () => {
    expect(placementFor({ todo: ['a', 'b'], doing: [], done: [] }, 'a')).toEqual({
      columnId: 'todo',
      beforeTaskId: 'b',
    });
  });

  it('names only the column when it is alone there', () => {
    expect(placementFor({ todo: [], doing: ['d'], done: [] }, 'd')).toEqual({ columnId: 'doing' });
  });

  it('gives nothing for a card that is not on the board', () => {
    expect(placementFor(lanes(), 'ghost')).toBeNull();
  });
});

describe('hasMoved', () => {
  it('sees a different column or a different spot, and nothing else', () => {
    const start = lanes();
    expect(hasMoved(start, moveInLanes(start, 'a', 'c'), 'a')).toBe(true);
    expect(hasMoved(start, moveInLanes(start, 'a', 'd'), 'a')).toBe(true);
    expect(hasMoved(start, { ...start }, 'a')).toBe(false);
  });
});

describe('laneOf', () => {
  it('finds the column of a task', () => {
    expect(laneOf(lanes(), 'd')).toBe('doing');
    expect(laneOf(lanes(), 'x')).toBeUndefined();
  });
});
