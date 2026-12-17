import { describe, expect, it } from 'vitest';
import { ROLES, roleSchema } from './roles.js';

describe('roleSchema', () => {
  it('accepts every defined role', () => {
    for (const role of ROLES) {
      expect(roleSchema.parse(role)).toBe(role);
    }
  });

  it('rejects unknown roles', () => {
    expect(roleSchema.safeParse('superuser').success).toBe(false);
  });
});
