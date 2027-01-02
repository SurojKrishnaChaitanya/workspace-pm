import { describe, expect, it } from 'vitest';
import { REALTIME_RESOURCES, realtimeChangeSchema } from './realtime.js';

describe('realtimeChangeSchema', () => {
  it('accepts every resource with and without ids', () => {
    for (const resource of REALTIME_RESOURCES) {
      expect(realtimeChangeSchema.safeParse({ resource }).success).toBe(true);
    }
    expect(
      realtimeChangeSchema.safeParse({
        resource: 'members',
        userId: 'u1',
        removed: true,
      }).success,
    ).toBe(true);
  });

  it('rejects unknown resources, wrong types and oversized ids', () => {
    expect(realtimeChangeSchema.safeParse({ resource: 'secrets' }).success).toBe(false);
    expect(realtimeChangeSchema.safeParse({}).success).toBe(false);
    expect(realtimeChangeSchema.safeParse({ resource: 'tasks', projectId: 5 }).success).toBe(false);
    expect(
      realtimeChangeSchema.safeParse({ resource: 'tasks', projectId: 'x'.repeat(65) }).success,
    ).toBe(false);
  });

  it('drops anything extra, so a message can never carry content', () => {
    const parsed = realtimeChangeSchema.parse({ resource: 'tasks', title: 'secret plan' });
    expect(parsed).toEqual({ resource: 'tasks' });
  });
});
