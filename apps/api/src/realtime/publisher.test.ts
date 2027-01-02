import type { RealtimeChange } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { describeChange } from './publisher.js';

describe('describeChange', () => {
  const cases: Array<[string, string, string, RealtimeChange | null]> = [
    ['renaming the workspace', 'PATCH', '/', { resource: 'workspace' }],
    ['changing a role', 'PATCH', '/members/u1', { resource: 'members', userId: 'u1' }],
    [
      'removing a member',
      'DELETE',
      '/members/u1',
      { resource: 'members', userId: 'u1', removed: true },
    ],
    ['inviting', 'POST', '/invitations', { resource: 'invitations' }],
    ['revoking an invitation', 'DELETE', '/invitations/i1', { resource: 'invitations' }],
    ['creating a project', 'POST', '/projects', { resource: 'projects' }],
    ['editing a project', 'PATCH', '/projects/p1', { resource: 'projects', projectId: 'p1' }],
    ['archiving', 'POST', '/projects/p1/archive', { resource: 'projects', projectId: 'p1' }],
    [
      'removing a column',
      'DELETE',
      '/projects/p1/columns/c1',
      { resource: 'projects', projectId: 'p1' },
    ],
    ['adding a task', 'POST', '/projects/p1/tasks', { resource: 'tasks', projectId: 'p1' }],
    [
      'editing a task',
      'PATCH',
      '/projects/p1/tasks/t1',
      { resource: 'tasks', projectId: 'p1', taskId: 't1' },
    ],
    [
      'moving a task',
      'POST',
      '/projects/p1/tasks/t1/move',
      { resource: 'tasks', projectId: 'p1', taskId: 't1' },
    ],
    [
      'deleting a task',
      'DELETE',
      '/projects/p1/tasks/t1',
      { resource: 'tasks', projectId: 'p1', taskId: 't1' },
    ],
    [
      'commenting',
      'POST',
      '/projects/p1/tasks/t1/comments',
      { resource: 'comments', projectId: 'p1', taskId: 't1' },
    ],
    [
      'editing a comment',
      'PATCH',
      '/projects/p1/tasks/t1/comments/c1',
      { resource: 'comments', projectId: 'p1', taskId: 't1' },
    ],
    ['creating a label', 'POST', '/labels', { resource: 'labels' }],
    ['deleting a label', 'DELETE', '/labels/l1', { resource: 'labels' }],
    ['something this does not know', 'POST', '/something-new/x', { resource: 'all' }],
  ];

  it.each(cases)('%s', (_name, method, path, expected) => {
    expect(describeChange(method, path)).toEqual(expected);
  });

  it.each(['GET', 'HEAD', 'OPTIONS', 'get'])('says nothing about a %s', (method) => {
    expect(describeChange(method, '/projects/p1/tasks')).toBeNull();
  });

  it('never announces the audit log, and never carries more than ids', () => {
    expect(describeChange('POST', '/audit')).toBeNull();
    for (const [, method, path] of cases) {
      const keys = Object.keys(describeChange(method, path) ?? {});
      expect(
        keys.every((k) => ['resource', 'projectId', 'taskId', 'userId', 'removed'].includes(k)),
      ).toBe(true);
    }
  });
});
