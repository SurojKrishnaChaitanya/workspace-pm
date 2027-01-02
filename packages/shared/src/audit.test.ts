import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, listAuditQuerySchema } from './audit.js';

describe('listAuditQuerySchema', () => {
  it('defaults to a page of 50', () => {
    expect(listAuditQuerySchema.parse({})).toEqual({ limit: 50 });
  });

  it('reads a limit given as text, as query strings are', () => {
    expect(listAuditQuerySchema.parse({ limit: '20' }).limit).toBe(20);
  });

  it.each([0, 101, -1, 1.5, 'many'])('refuses a limit of %s', (limit) => {
    expect(listAuditQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it('accepts a known action and refuses an unknown one', () => {
    expect(listAuditQuerySchema.safeParse({ action: 'member.removed' }).success).toBe(true);
    expect(listAuditQuerySchema.safeParse({ action: 'made.up' }).success).toBe(false);
  });

  it('refuses an empty or oversized cursor and actor', () => {
    expect(listAuditQuerySchema.safeParse({ cursor: '' }).success).toBe(false);
    expect(listAuditQuerySchema.safeParse({ cursor: 'x'.repeat(65) }).success).toBe(false);
    expect(listAuditQuerySchema.safeParse({ actorId: '' }).success).toBe(false);
  });
});

describe('audit actions', () => {
  it('are unique and written as area.thing', () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const action of AUDIT_ACTIONS) expect(action).toMatch(/^[a-z]+\.[a-z_]+$/);
  });
});
