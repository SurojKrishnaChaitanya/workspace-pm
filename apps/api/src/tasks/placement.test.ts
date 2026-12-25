import { describe, expect, it } from 'vitest';
import { BadNeighbourError, MIN_GAP, POSITION_GAP, planPlacement } from './placement.js';

const column = (...positions: number[]) =>
  positions.map((position, i) => ({ id: `t${i}`, position }));

describe('planPlacement', () => {
  it('puts the first task of an empty column at the first position', () => {
    expect(planPlacement([])).toEqual({ kind: 'at', position: POSITION_GAP });
    expect(planPlacement([], undefined, undefined)).toEqual({ kind: 'at', position: POSITION_GAP });
  });

  it('puts a task at the bottom when no neighbour is named', () => {
    expect(planPlacement(column(1000, 2000))).toEqual({ kind: 'at', position: 3000 });
  });

  it('puts a task below the one named, at the middle of the gap', () => {
    expect(planPlacement(column(1000, 2000, 3000), undefined, 't0')).toEqual({
      kind: 'at',
      position: 1500,
    });
  });

  it('puts a task above the one named, at the middle of the gap', () => {
    expect(planPlacement(column(1000, 2000, 3000), 't2')).toEqual({ kind: 'at', position: 2500 });
  });

  it('puts a task at the very top, and at the very bottom, using a full gap', () => {
    expect(planPlacement(column(1000, 2000), 't0')).toEqual({ kind: 'at', position: 0 });
    expect(planPlacement(column(1000, 2000), undefined, 't1')).toEqual({
      kind: 'at',
      position: 3000,
    });
    // The top can go below zero: positions only need to be in order
    expect(planPlacement(column(0, 1000), 't0')).toEqual({ kind: 'at', position: -1000 });
  });

  it('puts a task between two named neighbours', () => {
    expect(planPlacement(column(1000, 2000, 3000), 't2', 't1')).toEqual({
      kind: 'at',
      position: 2500,
    });
  });

  it('places right below `after` when something was added between the two named tasks', () => {
    // The client saw t0 and t2 side by side, but t1 arrived meanwhile
    expect(planPlacement(column(1000, 2000, 3000), 't2', 't0')).toEqual({
      kind: 'at',
      position: 1500,
    });
  });

  it('refuses neighbours that are not in the column', () => {
    expect(() => planPlacement(column(1000), 'ghost')).toThrow(BadNeighbourError);
    expect(() => planPlacement(column(1000), undefined, 'ghost')).toThrow(BadNeighbourError);
    expect(() => planPlacement(column(1000, 2000), 'ghost', 't0')).toThrow(BadNeighbourError);
  });

  it('refuses two neighbours given in the wrong order', () => {
    expect(() => planPlacement(column(1000, 2000, 3000), 't0', 't2')).toThrow(BadNeighbourError);
    expect(() => planPlacement(column(1000, 2000), 't1', 't1')).toThrow(BadNeighbourError);
  });

  it('asks for the column to be re-spaced when there is no room left', () => {
    expect(planPlacement(column(1000, 1000 + MIN_GAP / 2), undefined, 't0')).toEqual({
      kind: 'respace',
      slot: 1,
    });
    // Two tasks with the very same position (from two simultaneous moves) also need it
    expect(planPlacement(column(1000, 1000), undefined, 't0')).toEqual({
      kind: 'respace',
      slot: 1,
    });
  });

  it('always keeps tasks in order, however many times they are squeezed into one spot', () => {
    // Simulate: keep inserting a new task right below the first one, applying each plan
    let tasks = column(1000, 2000);
    let respaced = 0;
    for (let i = 0; i < 200; i++) {
      const newId = `new${i}`;
      const plan = planPlacement(tasks, undefined, 't0');
      if (plan.kind === 'at') {
        tasks = [...tasks, { id: newId, position: plan.position }].sort(
          (a, b) => a.position - b.position,
        );
      } else {
        respaced += 1;
        const ids = tasks.map((t) => t.id);
        ids.splice(plan.slot, 0, newId);
        tasks = ids.map((id, index) => ({ id, position: (index + 1) * POSITION_GAP }));
      }

      const positions = tasks.map((t) => t.position);
      expect(positions, `after insert ${i}`).toEqual([...positions].sort((a, b) => a - b));
      expect(new Set(positions).size, `after insert ${i}`).toBe(positions.length);
      expect(tasks[1]?.id, `after insert ${i}`).toBe(newId); // always right below t0
    }
    expect(respaced).toBeGreaterThan(0); // it really did run out of room, and recovered
  });
});
