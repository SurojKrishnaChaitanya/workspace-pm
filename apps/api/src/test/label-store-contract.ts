import { beforeEach, describe, expect, it } from 'vitest';
import { TenantContextError, runWithTenant } from '../tenancy/context.js';
import { LabelNameTakenError } from '../labels/store.js';
import type { LabelStore } from '../labels/store.js';

export interface LabelContractContext {
  store: LabelStore;
  tenantA: string;
  tenantB: string;
  user: string;
  /** An id in the right format for this store that matches nothing */
  unknownId: string;
}

/**
 * The behaviour every LabelStore must have. Runs against the in-memory store always, and
 * against the real MongoDB store (with the real tenant plugin) when TEST_MONGODB_URI is set.
 */
export function describeLabelStoreContract(
  name: string,
  setup: () => Promise<LabelContractContext>,
) {
  describe(`${name} follows the LabelStore contract`, () => {
    let ctx: LabelContractContext;
    let store: LabelStore;

    beforeEach(async () => {
      ctx = await setup();
      store = ctx.store;
    });

    const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
      runWithTenant({ tenantId, userId: ctx.user, role: 'owner' }, fn);
    const inA = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantA, fn);
    const inB = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantB, fn);

    const make = (labelName = 'Bug', color = '#ef4444') =>
      store.create({ name: labelName, color, createdBy: ctx.user });

    it('creates a label and finds it again', () =>
      inA(async () => {
        const label = await make('Bug', '#ef4444');

        expect(label).toMatchObject({
          name: 'Bug',
          color: '#ef4444',
          createdBy: ctx.user,
          tenantId: ctx.tenantA,
        });
        expect(label.createdAt).toBeInstanceOf(Date);
        expect(await store.findById(label.id)).toEqual(label);
        expect(await store.findById(ctx.unknownId)).toBeNull();
        expect(await store.findById('not-an-id')).toBeNull();
      }));

    it('refuses a second label with the same name, whatever the capitals, in one workspace', () =>
      inA(async () => {
        await make('Bug');
        await expect(make('Bug')).rejects.toBeInstanceOf(LabelNameTakenError);
        await expect(make('bug')).rejects.toBeInstanceOf(LabelNameTakenError);
        await expect(make('  BUG  ')).rejects.toBeInstanceOf(LabelNameTakenError);
        expect(await store.count()).toBe(1);
      }));

    it('allows the same name in different workspaces', async () => {
      await inA(() => make('Bug'));
      await expect(inB(() => make('Bug'))).resolves.toMatchObject({ tenantId: ctx.tenantB });
    });

    it('lists and counts only the current workspace, oldest first', async () => {
      const first = await inA(() => make('One'));
      const second = await inA(() => make('Two'));
      await inB(() => make('Other'));

      expect((await inA(() => store.list())).map((l) => l.id)).toEqual([first.id, second.id]);
      expect(await inA(() => store.count())).toBe(2);
      expect(await inB(() => store.count())).toBe(1);
    });

    it('finds several labels at once, leaving out unknown, malformed and foreign ids', async () => {
      const mine = await inA(() => make('Mine'));
      const alsoMine = await inA(() => make('AlsoMine'));
      const theirs = await inB(() => make('Theirs'));

      await inA(async () => {
        const found = await store.findByIds([
          mine.id,
          alsoMine.id,
          ctx.unknownId,
          'not-an-id',
          theirs.id,
        ]);
        expect(found.map((l) => l.id).sort()).toEqual([mine.id, alsoMine.id].sort());
        expect(await store.findByIds([])).toEqual([]);
      });
    });

    it('renames and recolours, and renaming to its own name in other capitals is fine', () =>
      inA(async () => {
        const label = await make('Bug', '#ef4444');

        expect(await store.update(label.id, { color: '#000000' })).toMatchObject({
          name: 'Bug',
          color: '#000000',
        });
        expect(await store.update(label.id, { name: 'BUG' })).toMatchObject({ name: 'BUG' });
        expect(await store.update(label.id, { name: 'Defect', color: '#111111' })).toMatchObject({
          name: 'Defect',
          color: '#111111',
        });
        expect(await store.update(ctx.unknownId, { name: 'X' })).toBeNull();
        expect(await store.update('not-an-id', { name: 'X' })).toBeNull();
      }));

    it('refuses to rename a label to a name another label has', () =>
      inA(async () => {
        await make('Bug');
        const other = await make('Feature');

        await expect(store.update(other.id, { name: 'bug' })).rejects.toBeInstanceOf(
          LabelNameTakenError,
        );
        expect((await store.findById(other.id))?.name).toBe('Feature');
      }));

    it('frees a name for reuse after the label is deleted', () =>
      inA(async () => {
        const label = await make('Bug');

        expect(await store.delete(label.id)).toBe(true);
        expect(await store.delete(label.id)).toBe(false);
        expect(await store.delete('not-an-id')).toBe(false);
        await expect(make('Bug')).resolves.toMatchObject({ name: 'Bug' });
      }));

    it("cannot see, change or delete another workspace's label", async () => {
      const label = await inA(() => make('Secret'));

      await inB(async () => {
        expect(await store.findById(label.id)).toBeNull();
        expect(await store.findByIds([label.id])).toEqual([]);
        expect(await store.update(label.id, { name: 'Hijacked' })).toBeNull();
        expect(await store.delete(label.id)).toBe(false);
      });
      expect(await inA(() => store.findById(label.id))).toEqual(label);
    });

    it('fails closed when no workspace is in scope', async () => {
      await expect(store.list()).rejects.toBeInstanceOf(TenantContextError);
      await expect(store.count()).rejects.toBeInstanceOf(TenantContextError);
      await expect(make()).rejects.toBeInstanceOf(TenantContextError);
      await expect(store.findById(ctx.unknownId)).rejects.toBeInstanceOf(TenantContextError);
    });
  });
}
