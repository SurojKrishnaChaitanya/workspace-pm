import type { Role } from './roles.js';

/**
 * WHO MAY DO WHAT. This one table is the single source of truth: the API checks it before
 * acting, and the web app reads it to decide which buttons to show. (Hiding a button is only a
 * convenience; the API is what actually refuses.)
 *
 * To change a rule, change it here and in permissions.test.ts, which spells the whole table out
 * on purpose so a permission can never change by accident.
 */
export const ACTIONS = [
  'workspace.rename',

  'member.view',
  'member.invite',
  'member.inviteAdmin',
  'member.changeRole',
  'member.remove',
  'member.leave',

  'project.view',
  'project.create',
  'project.update',
  'project.archive',
  'column.manage',

  'task.view',
  'task.create',
  'task.update',
  'task.move',
  'task.delete',

  'comment.view',
  'comment.create',
  'comment.edit',
  'comment.delete',

  'label.view',
  'label.create',
  'label.update',
  'label.delete',

  'audit.view',

  'billing.view',
  'billing.manage',
] as const;

export type Action = (typeof ACTIONS)[number];

/** `true`: always. `'own'`: only for things the person created themselves. Missing: never. */
type Grant = true | 'own';

const ALL: Partial<Record<Role, Grant>> = { owner: true, admin: true, member: true, viewer: true };
const EDITORS: Partial<Record<Role, Grant>> = { owner: true, admin: true, member: true };
const MANAGERS: Partial<Record<Role, Grant>> = { owner: true, admin: true };

const TABLE: Record<Action, Partial<Record<Role, Grant>>> = {
  'workspace.rename': MANAGERS,

  'member.view': ALL,
  'member.invite': MANAGERS,
  'member.inviteAdmin': { owner: true }, // admins cannot create more admins
  // Further limited by canManageMember: nobody touches people at or above their own level
  'member.changeRole': MANAGERS,
  'member.remove': MANAGERS,
  // The owner cannot leave: a workspace must always have one
  'member.leave': { admin: true, member: true, viewer: true },

  'project.view': ALL,
  'project.create': MANAGERS,
  'project.update': MANAGERS,
  'project.archive': MANAGERS,
  'column.manage': MANAGERS,

  'task.view': ALL,
  'task.create': EDITORS,
  'task.update': EDITORS,
  'task.move': EDITORS,
  'task.delete': { owner: true, admin: true, member: 'own' },

  'comment.view': ALL,
  'comment.create': EDITORS,
  'comment.edit': { owner: 'own', admin: 'own', member: 'own' },
  'comment.delete': { owner: true, admin: true, member: 'own' },

  'label.view': ALL,
  'label.create': EDITORS,
  'label.update': MANAGERS,
  'label.delete': MANAGERS,

  // The activity log shows who did what, including to whom: for the people who manage the team
  'audit.view': MANAGERS,

  // Seeing the plan and usage is for managers; changing the plan or paying is for the owner only
  'billing.view': MANAGERS,
  'billing.manage': { owner: true },
};

/**
 * Whether `role` may do `action`. For actions that are "own only" for some roles (deleting a
 * task, editing a comment), say whether the person created the thing: `can(role, action, { own })`.
 */
export function can(role: Role, action: Action, options: { own?: boolean } = {}): boolean {
  const grant = TABLE[action][role];
  if (grant === true) return true;
  if (grant === 'own') return options.own === true;
  return false;
}

/** True if some role is only allowed this action on its own things, so a bare role check is not enough. */
export function dependsOnOwnership(action: Action): boolean {
  return Object.values(TABLE[action]).includes('own');
}

/**
 * Whether `actor` may change or remove a member who currently has `target` role.
 * Owners can manage everyone else; admins can manage members and viewers; nobody else manages anyone.
 */
export function canManageMember(actor: Role, target: Role): boolean {
  if (actor === 'owner') return target !== 'owner';
  if (actor === 'admin') return target === 'member' || target === 'viewer';
  return false;
}

/** The roles `actor` may hand out (when changing a role). Nobody can make an owner. */
export function assignableRoles(actor: Role): Exclude<Role, 'owner'>[] {
  if (actor === 'owner') return ['admin', 'member', 'viewer'];
  if (actor === 'admin') return ['member', 'viewer'];
  return [];
}
