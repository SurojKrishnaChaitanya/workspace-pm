import type { AuditAction, AuditDetails, AuditEvent, AuditTargetType, Role } from '@app/shared';

export interface NewAuditEvent {
  action: AuditAction;
  actorId: string;
  actorRole: Role;
  target: { type: AuditTargetType; id: string; label: string | null };
  details: AuditDetails;
}

export interface AuditPage {
  /** Newest first */
  events: AuditEvent[];
  nextCursor: string | null;
}

/**
 * Where audit events are kept. Like every workspace-owned store it takes no workspace id: the
 * workspace comes from the request context.
 *
 * There is deliberately NO update and NO delete. An audit log that can be edited is not one.
 * (The only way events disappear is MongoDB's expiry after the retention period.)
 */
export interface AuditStore {
  append(event: NewAuditEvent): Promise<AuditEvent>;

  list(query: {
    limit: number;
    /** Return only events older than the event with this id (the previous page's nextCursor) */
    cursor?: string;
    action?: AuditAction;
    actorId?: string;
  }): Promise<AuditPage>;
}

/** How long events are kept. After this MongoDB deletes them by itself. */
export const AUDIT_RETENTION_DAYS = 365;
