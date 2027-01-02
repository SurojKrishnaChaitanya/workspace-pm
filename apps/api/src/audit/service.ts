import { can } from '@app/shared';
import type {
  AuditDetails,
  AuditListResponse,
  AuditAction,
  AuditTargetType,
  ListAuditQuery,
} from '@app/shared';
import { ForbiddenError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import { runWithTenant } from '../tenancy/context.js';
import type { Actor } from '../workspaces/actor.js';
import type { AuditStore } from './store.js';

export interface AuditEventInput {
  action: AuditAction;
  target: { type: AuditTargetType; id: string; label?: string | null };
  details?: AuditDetails;
}

const MAX_TEXT = 200;
const MAX_DETAIL_KEYS = 10;

const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

/** Keeps an event small whatever the caller passes: at most 10 facts, text cut to 200 characters. */
export function sanitizeDetails(details: AuditDetails = {}): AuditDetails {
  const clean: AuditDetails = {};
  for (const [key, value] of Object.entries(details).slice(0, MAX_DETAIL_KEYS)) {
    clean[key.slice(0, 50)] = typeof value === 'string' ? clip(value) : value;
  }
  return clean;
}

export interface AuditServiceDeps {
  store: AuditStore;
  logger: Pick<Logger, 'error'>;
}

export type AuditService = ReturnType<typeof createAuditService>;

export function createAuditService({ store, logger }: AuditServiceDeps) {
  return {
    /**
     * Writes one event. Call it AFTER the action succeeded. It never throws: a failure to write
     * the log must not undo or fail something that already happened. Instead the failure is
     * logged at error level with everything needed to reconstruct the event by hand.
     */
    async record(actor: Actor, event: AuditEventInput): Promise<void> {
      try {
        // The actor may not be inside a workspace request (accepting an invitation, for example),
        // so the event is written with its own workspace in scope
        await runWithTenant(
          { tenantId: actor.workspace.id, userId: actor.userId, role: actor.role },
          () =>
            store.append({
              action: event.action,
              actorId: actor.userId,
              actorRole: actor.role,
              target: {
                type: event.target.type,
                id: event.target.id,
                label: event.target.label ? clip(event.target.label) : null,
              },
              details: sanitizeDetails(event.details),
            }),
        );
      } catch (err) {
        logger.error(
          {
            err: err instanceof Error ? err.message : 'unknown',
            lostAuditEvent: {
              workspaceId: actor.workspace.id,
              actorId: actor.userId,
              action: event.action,
              target: event.target,
            },
          },
          'Could not write an audit event',
        );
      }
    },

    async list(actor: Actor, query: ListAuditQuery): Promise<AuditListResponse> {
      if (!can(actor.role, 'audit.view')) throw new ForbiddenError();
      return store.list({
        limit: query.limit,
        cursor: query.cursor,
        action: query.action,
        actorId: query.actorId,
      });
    },
  };
}
