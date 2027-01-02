import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  assignableRoles,
  can,
  canManageMember,
  dependsOnOwnership,
} from './permissions.js';
import type { Action } from './permissions.js';
import { ROLES } from './roles.js';
import type { Role } from './roles.js';

/**
 * The whole permission table, written out. If you change a rule on purpose, change it here too:
 * this is what stops a permission from changing by accident.
 *   Y = allowed,  o = only for things you created,  . = never
 */
const EXPECTED: Record<Action, string> = {
  //                      owner admin member viewer
  'workspace.rename': 'YY..',
  'member.view': 'YYYY',
  'member.invite': 'YY..',
  'member.inviteAdmin': 'Y...',
  'member.changeRole': 'YY..',
  'member.remove': 'YY..',
  'member.leave': '.YYY',
  'project.view': 'YYYY',
  'project.create': 'YY..',
  'project.update': 'YY..',
  'project.archive': 'YY..',
  'column.manage': 'YY..',
  'task.view': 'YYYY',
  'task.create': 'YYY.',
  'task.update': 'YYY.',
  'task.move': 'YYY.',
  'task.delete': 'YYo.',
  'comment.view': 'YYYY',
  'comment.create': 'YYY.',
  'comment.edit': 'ooo.',
  'comment.delete': 'YYo.',
  'label.view': 'YYYY',
  'label.create': 'YYY.',
  'label.update': 'YY..',
  'label.delete': 'YY..',
  'audit.view': 'YY..',
  'billing.view': 'YY..',
  'billing.manage': 'Y...',
};

const symbol = (role: Role, action: Action) =>
  can(role, action, { own: true }) ? (can(role, action) ? 'Y' : 'o') : '.';

describe('permission table', () => {
  it('lists every action in the expected table, and nothing else', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...ACTIONS].sort());
  });

  it.each(ACTIONS)('%s', (action) => {
    const actual = ROLES.map((role) => symbol(role, action)).join('');

    expect(actual).toBe(EXPECTED[action]);
  });

  it('only lets people act on their own things when they say it is theirs', () => {
    expect(can('member', 'task.delete')).toBe(false);
    expect(can('member', 'task.delete', { own: false })).toBe(false);
    expect(can('member', 'task.delete', { own: true })).toBe(true);
    expect(can('owner', 'task.delete')).toBe(true);
    expect(can('viewer', 'task.delete', { own: true })).toBe(false);
  });

  it('never gives a lower role something a higher role lacks (except leaving)', () => {
    const rank = { owner: 3, admin: 2, member: 1, viewer: 0 } as const;
    const power = (role: Role, action: Action) =>
      can(role, action) ? 2 : can(role, action, { own: true }) ? 1 : 0;

    for (const action of ACTIONS) {
      if (action === 'member.leave') continue; // the owner cannot leave, on purpose
      for (const lower of ROLES) {
        for (const higher of ROLES) {
          if (rank[higher] > rank[lower]) {
            expect(
              power(higher, action),
              `${higher} vs ${lower} on ${action}`,
            ).toBeGreaterThanOrEqual(power(lower, action));
          }
        }
      }
    }
  });

  it('knows which actions depend on who created the thing', () => {
    expect(ACTIONS.filter(dependsOnOwnership).sort()).toEqual([
      'comment.delete',
      'comment.edit',
      'task.delete',
    ]);
  });
});

describe('managing other members', () => {
  it.each([
    ['owner', 'admin', true],
    ['owner', 'member', true],
    ['owner', 'viewer', true],
    ['owner', 'owner', false],
    ['admin', 'member', true],
    ['admin', 'viewer', true],
    ['admin', 'admin', false],
    ['admin', 'owner', false],
    ['member', 'viewer', false],
    ['member', 'member', false],
    ['viewer', 'viewer', false],
  ] as const)('%s managing a %s: %s', (actor, target, expected) => {
    expect(canManageMember(actor, target)).toBe(expected);
  });

  it('hands out roles only below your own, and never owner', () => {
    expect(assignableRoles('owner')).toEqual(['admin', 'member', 'viewer']);
    expect(assignableRoles('admin')).toEqual(['member', 'viewer']);
    expect(assignableRoles('member')).toEqual([]);
    expect(assignableRoles('viewer')).toEqual([]);
    for (const role of ROLES) expect(assignableRoles(role)).not.toContain('owner');
  });
});
