import type { Role } from '@app/shared';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { ForbiddenError } from '../lib/errors.js';
import { authorize, requirePermission } from './require-permission.js';

const resWith = (role: Role) =>
  ({
    locals: { workspace: { workspace: { id: 'w', name: 'W', slug: 'w', plan: 'free' }, role } },
  }) as unknown as Response;

describe('requirePermission', () => {
  it('lets a role through when the table allows the action', () => {
    const next = vi.fn();
    requirePermission('project.create')({} as never, resWith('admin'), next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('refuses a role the table does not allow', () => {
    const next = vi.fn();
    expect(() => requirePermission('project.create')({} as never, resWith('member'), next)).toThrow(
      ForbiddenError,
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses to be built for an action that depends on who owns the record', () => {
    expect(() => requirePermission('task.delete')).toThrow(/owns the record/);
    expect(() => requirePermission('comment.edit')).toThrow(/owns the record/);
  });
});

describe('authorize', () => {
  it('decides ownership-dependent actions using `own`', () => {
    expect(() => authorize(resWith('member'), 'task.delete', { own: true })).not.toThrow();
    expect(() => authorize(resWith('member'), 'task.delete', { own: false })).toThrow(
      ForbiddenError,
    );
    expect(() => authorize(resWith('admin'), 'task.delete', { own: false })).not.toThrow();
    expect(() => authorize(resWith('viewer'), 'task.delete', { own: true })).toThrow(
      ForbiddenError,
    );
  });
});
