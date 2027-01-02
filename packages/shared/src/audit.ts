import { z } from 'zod';
import type { Role } from './roles.js';

/**
 * The audit log: a permanent record of who did what in a workspace. It records changes to
 * people, access and structure and anything destructive, not every edit (a task moving
 * between columns is not an audit event; deleting the task is).
 */
export const AUDIT_ACTIONS = [
  'workspace.renamed',
  'member.joined',
  'member.left',
  'member.removed',
  'member.role_changed',
  'invitation.created',
  'invitation.revoked',
  'project.created',
  'project.updated',
  'project.archived',
  'project.restored',
  'project.column_removed',
  'task.deleted',
  'label.created',
  'label.deleted',
  'comment.deleted_by_other',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_TARGET_TYPES = [
  'workspace',
  'member',
  'invitation',
  'project',
  'task',
  'label',
  'comment',
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

/** Small facts about the event ("from" and "to" of a change). Never secrets, never bodies of text. */
export type AuditDetails = Record<string, string | number | boolean | null>;

export interface AuditEvent {
  id: string;
  action: AuditAction;
  actorId: string;
  /** The actor's role at that moment: roles change, history should not */
  actorRole: Role;
  target: { type: AuditTargetType; id: string; label: string | null };
  details: AuditDetails;
  createdAt: string;
}

export const AUDIT_PAGE_SIZE = 50;

export const listAuditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(AUDIT_PAGE_SIZE),
  /** The `nextCursor` of the previous page */
  cursor: z.string().min(1).max(64).optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  actorId: z.string().min(1).max(64).optional(),
});
export type ListAuditQuery = z.infer<typeof listAuditQuerySchema>;

export interface AuditListResponse {
  /** Newest first */
  events: AuditEvent[];
  /** Pass it back as `cursor` for the next page; null when there is no more */
  nextCursor: string | null;
}
