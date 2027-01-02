import { beforeEach, describe, expect, it } from 'vitest';
import type { AuditAction } from '@app/shared';
import type { AuditStore, NewAuditEvent } from '../audit/store.js';
import { TenantContextError, runWithTenant } from '../tenancy/context.js';

export interface AuditContractContext {
  store: AuditStore;
  tenantA: string;
  tenantB: string;
  user: string;
  otherUser: string;
  /** Makes a new id in the right format for this store */
  newId: () => string;
}

/**
 * The behaviour every AuditStore must have. Runs against the in-memory store always, and against
 * the real MongoDB store (with the real tenant plugin) when TEST_MONGODB_URI is set.
 */
export function describeAuditStoreContract(
  name: string,
  setup: () => Promise<AuditContractContext>,
) {
  describe(`${name} follows the AuditStore contract`, () => {
    let ctx: AuditContractContext;
    let store: AuditStore;

    beforeEach(async () => {
      ctx = await setup();
      store = ctx.store;
    });

    const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
      runWithTenant({ tenantId, userId: ctx.user, role: 'owner' }, fn);
    const inA = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantA, fn);
    const inB = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantB, fn);

    const event = (overrides: Partial<NewAuditEvent> = {}): NewAuditEvent => ({
      action: 'project.created',
      actorId: ctx.user,
      actorRole: 'owner',
      target: { type: 'project', id: 'p1', label: 'Website' },
      details: {},
      ...overrides,
    });
    const log = (action: AuditAction, overrides: Partial<NewAuditEvent> = {}) =>
      store.append(event({ action, ...overrides }));
    const actions = async (query: Parameters<AuditStore['list']>[0]) =>
      (await store.list(query)).events.map((e) => e.action);

    it('stores an event with everything that was given', () =>
      inA(async () => {
        const saved = await store.append(
          event({
            action: 'member.role_changed',
            actorRole: 'admin',
            target: { type: 'member', id: ctx.otherUser, label: 'Sam' },
            details: { from: 'member', to: 'admin', count: 2, flag: true, none: null },
          }),
        );
        expect(saved.id).toBeTruthy();
        expect(saved).toMatchObject({
          action: 'member.role_changed',
          actorId: ctx.user,
          actorRole: 'admin',
          target: { type: 'member', id: ctx.otherUser, label: 'Sam' },
          details: { from: 'member', to: 'admin', count: 2, flag: true, none: null },
        });
        expect(Number.isNaN(Date.parse(saved.createdAt))).toBe(false);

        const { events } = await store.list({ limit: 10 });
        expect(events).toEqual([saved]);
      }));

    it('keeps a missing label as null and empty details as an empty object', () =>
      inA(async () => {
        const saved = await store.append(
          event({ target: { type: 'task', id: 't1', label: null } }),
        );
        expect(saved.target.label).toBeNull();
        expect(saved.details).toEqual({});
      }));

    it('lists newest first', () =>
      inA(async () => {
        await log('project.created');
        await log('project.updated');
        await log('project.archived');
        expect(await actions({ limit: 10 })).toEqual([
          'project.archived',
          'project.updated',
          'project.created',
        ]);
      }));

    it('pages through everything exactly once, and the last page has no cursor', () =>
      inA(async () => {
        for (let i = 0; i < 5; i += 1) await log('task.deleted', { details: { n: i } });

        const seen: number[] = [];
        let cursor: string | undefined;
        let pages = 0;
        do {
          const page = await store.list({ limit: 2, cursor });
          seen.push(...page.events.map((e) => e.details.n as number));
          cursor = page.nextCursor ?? undefined;
          pages += 1;
        } while (cursor && pages < 10);

        expect(seen).toEqual([4, 3, 2, 1, 0]);
        expect(pages).toBe(3);
      }));

    it('has no next page when the results fit exactly', () =>
      inA(async () => {
        await log('label.created');
        await log('label.created');
        const page = await store.list({ limit: 2 });
        expect(page.events).toHaveLength(2);
        expect(page.nextCursor).toBeNull();
      }));

    it('an empty log is an empty page', () =>
      inA(async () => {
        expect(await store.list({ limit: 10 })).toEqual({ events: [], nextCursor: null });
      }));

    it('keeps paging stable when new events arrive between pages', () =>
      inA(async () => {
        await log('label.created', { details: { n: 1 } });
        await log('label.created', { details: { n: 2 } });
        await log('label.created', { details: { n: 3 } });
        const first = await store.list({ limit: 2 });
        await log('label.created', { details: { n: 4 } });
        const second = await store.list({ limit: 2, cursor: first.nextCursor as string });
        expect(first.events.map((e) => e.details.n)).toEqual([3, 2]);
        expect(second.events.map((e) => e.details.n)).toEqual([1]);
      }));

    it('filters by action, by person, and by both', () =>
      inA(async () => {
        await log('project.created');
        await log('label.created', { actorId: ctx.otherUser });
        await log('project.created', { actorId: ctx.otherUser });

        expect(await actions({ limit: 10, action: 'project.created' })).toHaveLength(2);
        expect(await actions({ limit: 10, actorId: ctx.otherUser })).toHaveLength(2);
        expect(
          await actions({ limit: 10, action: 'project.created', actorId: ctx.otherUser }),
        ).toEqual(['project.created']);
        expect(await actions({ limit: 10, action: 'task.deleted' })).toEqual([]);
      }));

    it('pages inside a filter', () =>
      inA(async () => {
        for (let i = 0; i < 3; i += 1) {
          await log('project.created');
          await log('label.created');
        }
        const first = await store.list({ limit: 2, action: 'label.created' });
        expect(first.events).toHaveLength(2);
        expect(first.nextCursor).not.toBeNull();
        const second = await store.list({
          limit: 2,
          action: 'label.created',
          cursor: first.nextCursor as string,
        });
        expect(second.events).toHaveLength(1);
        expect(second.nextCursor).toBeNull();
      }));

    it('treats a cursor or person id that is not an id as no results, not an error', () =>
      inA(async () => {
        await log('label.created');
        expect(await store.list({ limit: 10, cursor: 'not-an-id' })).toEqual({
          events: [],
          nextCursor: null,
        });
        expect(await store.list({ limit: 10, actorId: 'not-an-id' })).toEqual({
          events: [],
          nextCursor: null,
        });
      }));

    it('keeps each workspace to its own events', async () => {
      await inA(() => log('project.created'));
      await inB(() => log('label.created'));
      expect(await inA(() => actions({ limit: 10 }))).toEqual(['project.created']);
      expect(await inB(() => actions({ limit: 10 }))).toEqual(['label.created']);
    });

    it("never uses another workspace's event as a cursor into its own log", async () => {
      const other = await inB(() => log('label.created'));
      await inA(() => log('project.created'));
      // The id is valid, but it belongs to B. A sees only its own events older than it.
      const page = await inA(() => store.list({ limit: 10, cursor: other.id }));
      expect(page.events.every((e) => e.action === 'project.created')).toBe(true);
    });

    it('refuses to work outside a workspace', async () => {
      await expect(store.append(event())).rejects.toBeInstanceOf(TenantContextError);
      await expect(store.list({ limit: 10 })).rejects.toBeInstanceOf(TenantContextError);
    });

    it('has no way to change or remove an event', () => {
      expect(Object.keys(store).sort()).toEqual(['append', 'list']);
    });
  });
}
