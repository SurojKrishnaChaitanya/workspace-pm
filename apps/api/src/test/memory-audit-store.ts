import type { AuditEvent } from '@app/shared';
import type { AuditStore } from '../audit/store.js';
import { requireTenant } from '../tenancy/context.js';

const isId = (value: string) => /^[0-9a-f]{24}$/i.test(value);

/** The same rules as the MongoDB audit store, in memory. Both must pass audit-store-contract.ts. */
export function createMemoryAuditStore(options: { now?: () => Date } = {}): AuditStore {
  const now = options.now ?? (() => new Date());
  const rows: Array<{ tenantId: string; event: AuditEvent }> = [];
  let seq = 0;

  return {
    async append(event) {
      const { tenantId } = requireTenant();
      seq += 1;
      // Zero-padded so that comparing ids as text orders them by creation, like ObjectIds do
      const stored: AuditEvent = {
        id: seq.toString(16).padStart(24, '0'),
        action: event.action,
        actorId: event.actorId,
        actorRole: event.actorRole,
        target: { ...event.target },
        details: { ...event.details },
        createdAt: now().toISOString(),
      };
      rows.push({ tenantId, event: stored });
      return structuredClone(stored);
    },

    async list({ limit, cursor, action, actorId }) {
      const { tenantId } = requireTenant();
      // Like MongoDB: a cursor that is not an id matches nothing. (An unknown person matches nothing anyway.)
      if (cursor && !isId(cursor)) {
        return { events: [], nextCursor: null };
      }
      const matching = rows
        .filter((row) => row.tenantId === tenantId)
        .map((row) => row.event)
        .filter(
          (e) =>
            (!cursor || e.id < cursor) &&
            (!action || e.action === action) &&
            (!actorId || e.actorId === actorId),
        )
        .sort((a, b) => (a.id < b.id ? 1 : -1));

      const page = matching.slice(0, limit);
      return {
        events: structuredClone(page),
        nextCursor: matching.length > limit ? (page.at(-1)?.id ?? null) : null,
      };
    },
  };
}
