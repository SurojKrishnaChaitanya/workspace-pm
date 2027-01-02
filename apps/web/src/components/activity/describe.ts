import type { AuditAction, AuditEvent } from '@app/shared';

/** The words for each kind of event, used by the filter. Order is the order shown. */
export const ACTION_LABELS: Record<AuditAction, string> = {
  'workspace.renamed': 'Workspace renamed',
  'member.joined': 'Member joined',
  'member.left': 'Member left',
  'member.removed': 'Member removed',
  'member.role_changed': 'Role changed',
  'invitation.created': 'Invitation sent',
  'invitation.revoked': 'Invitation revoked',
  'project.created': 'Project created',
  'project.updated': 'Project edited',
  'project.archived': 'Project archived',
  'project.restored': 'Project restored',
  'project.column_removed': 'Column removed',
  'task.deleted': 'Task deleted',
  'label.created': 'Label created',
  'label.deleted': 'Label deleted',
  'comment.deleted_by_other': "Someone else's comment deleted",
};

const text = (value: unknown, fallback: string) =>
  typeof value === 'string' && value ? value : fallback;
/** "the label “Bug”", or "a label" when the name is not known */
const named = (kind: string, name: string | null | undefined) =>
  name ? `the ${kind} “${name}”` : `a ${kind}`;
const quoted = (value: string | null | undefined, fallback: string) =>
  value ? `“${value}”` : fallback;

/**
 * One event as a sentence, without the actor ("created the project “Website”"). The actor is
 * shown separately, so a person who has since left still reads correctly. `nameOf` turns a user
 * id into a name, or null for someone who is no longer a member.
 */
export function describeEvent(
  event: AuditEvent,
  nameOf: (userId: string) => string | null,
): string {
  const { target, details } = event;
  const label = target.label;

  switch (event.action) {
    case 'workspace.renamed':
      return `renamed the workspace from ${quoted(text(details.from, ''), 'its old name')} to ${quoted(text(details.to, ''), 'a new name')}`;
    case 'member.joined':
      return `joined as ${text(details.role, 'a member')}`;
    case 'member.left':
      return 'left the workspace';
    case 'member.removed':
      return `removed ${label ?? 'a member'} (was ${text(details.role, 'a member')})`;
    case 'member.role_changed':
      return `changed the role of ${label ?? 'a member'} from ${text(details.from, '?')} to ${text(details.to, '?')}`;
    case 'invitation.created':
      return `invited ${label ?? 'someone'} as ${text(details.role, 'a member')}`;
    case 'invitation.revoked':
      return `revoked the invitation for ${label ?? 'someone'}`;
    case 'project.created':
      return `created ${named('project', label)}`;
    case 'project.updated':
      return `edited ${named('project', label)} (${text(details.fields, 'details')})`;
    case 'project.archived':
      return `archived ${named('project', label)}`;
    case 'project.restored':
      return `restored ${named('project', label)}`;
    case 'project.column_removed':
      return `removed the column ${quoted(text(details.column, ''), 'a column')} from ${quoted(label, 'a project')}`;
    case 'task.deleted': {
      const ref =
        typeof details.project === 'string' && typeof details.number === 'number'
          ? `${details.project}-${details.number} `
          : '';
      return `deleted ${label ? `the task ${ref}“${label}”` : 'a task'}`;
    }
    case 'label.created':
      return `created ${named('label', label)}`;
    case 'label.deleted':
      return `deleted ${named('label', label)}`;
    case 'comment.deleted_by_other': {
      const author = typeof details.authorId === 'string' ? nameOf(details.authorId) : null;
      return `deleted a comment by ${author ?? 'a former member'}`;
    }
  }
}
