import { beforeEach, describe, expect, it } from 'vitest';
import { TenantContextError, runWithTenant } from '../tenancy/context.js';
import { ColumnNotEmptyError, KeyTakenError } from '../projects/store.js';
import type { ProjectStore } from '../projects/store.js';

export interface ProjectContractContext {
  store: ProjectStore;
  /** Two workspaces and a user, with ids in the right format for this store */
  tenantA: string;
  tenantB: string;
  user: string;
  /** An id in the right format for this store that matches nothing */
  unknownId: string;
  /** Makes every column-removal mark look old, as if the process had crashed long ago. */
  expireRemovalMarks: () => Promise<void>;
}

const NAMES = ['To do', 'In progress', 'Done'];

/**
 * The behaviour every ProjectStore must have. Runs against the in-memory store always, and
 * against the real MongoDB store (with the real tenant plugin) when TEST_MONGODB_URI is set.
 */
export function describeProjectStoreContract(
  name: string,
  setup: () => Promise<ProjectContractContext>,
) {
  describe(`${name} follows the ProjectStore contract`, () => {
    let ctx: ProjectContractContext;
    let store: ProjectStore;

    beforeEach(async () => {
      ctx = await setup();
      store = ctx.store;
    });

    const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
      runWithTenant({ tenantId, userId: ctx.user, role: 'owner' }, fn);
    const inA = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantA, fn);
    const inB = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantB, fn);

    const make = (key = 'WEB', extra: { name?: string } = {}) =>
      store.create({
        key,
        name: extra.name ?? `Project ${key}`,
        description: 'about it',
        columns: NAMES,
        createdBy: ctx.user,
      });

    describe('creating and finding', () => {
      it('creates a project with its columns in order, active, in the current workspace', () =>
        inA(async () => {
          const project = await make();

          expect(project).toMatchObject({
            key: 'WEB',
            name: 'Project WEB',
            description: 'about it',
            archivedAt: null,
            columnsRev: 0,
            taskCounter: 0,
            createdBy: ctx.user,
            tenantId: ctx.tenantA,
          });
          expect(project.columns.map((c) => c.name)).toEqual(NAMES);
          expect(new Set(project.columns.map((c) => c.id)).size).toBe(3);
          expect(project.createdAt).toBeInstanceOf(Date);
          expect(await store.findById(project.id)).toEqual(project);
        }));

      it('returns null for an unknown id, and for text that is not an id at all', () =>
        inA(async () => {
          expect(await store.findById(ctx.unknownId)).toBeNull();
          expect(await store.findById('not-an-id')).toBeNull();
        }));

      it('refuses a second project with the same key in one workspace', () =>
        inA(async () => {
          await make('WEB');
          await expect(make('WEB')).rejects.toBeInstanceOf(KeyTakenError);
          expect(await store.list({ archived: false })).toHaveLength(1);
        }));

      it('allows the same key in different workspaces', async () => {
        await inA(() => make('WEB'));
        await expect(inB(() => make('WEB'))).resolves.toMatchObject({ tenantId: ctx.tenantB });
      });
    });

    describe('workspace isolation', () => {
      it('shows each workspace only its own projects', async () => {
        const a = await inA(() => make('AAA'));
        const b = await inB(() => make('BBB'));

        expect((await inA(() => store.list({ archived: false }))).map((p) => p.id)).toEqual([a.id]);
        expect((await inB(() => store.list({ archived: false }))).map((p) => p.id)).toEqual([b.id]);
      });

      it("cannot find, change or archive another workspace's project", async () => {
        const a = await inA(() => make('AAA'));
        const column = a.columns[0]?.id ?? '';

        await inB(async () => {
          expect(await store.findById(a.id)).toBeNull();
          expect(await store.update(a.id, { name: 'Hijacked' })).toBeNull();
          expect(await store.setArchived(a.id, new Date())).toBeNull();
          expect(await store.addColumn(a.id, 'Evil', 0)).toBeNull();
          expect(await store.renameColumn(a.id, column, 'Evil', 0)).toBeNull();
          expect(await store.removeColumn(a.id, column)).toBeNull();
          expect(
            await store.reorderColumns(
              a.id,
              [...a.columns].reverse().map((c) => c.id),
              0,
            ),
          ).toBeNull();
        });

        const after = await inA(() => store.findById(a.id));
        expect(after).toEqual(a);
      });

      it('fails closed when no workspace is in scope', async () => {
        await expect(store.list({ archived: false })).rejects.toBeInstanceOf(TenantContextError);
        await expect(make()).rejects.toBeInstanceOf(TenantContextError);
        await expect(store.findById(ctx.unknownId)).rejects.toBeInstanceOf(TenantContextError);
      });
    });

    describe('listing', () => {
      it('lists active and archived projects separately, oldest first', () =>
        inA(async () => {
          const first = await make('AAA');
          const second = await make('BBB');
          const third = await make('CCC');
          await store.setArchived(second.id, new Date());

          expect((await store.list({ archived: false })).map((p) => p.id)).toEqual([
            first.id,
            third.id,
          ]);
          expect((await store.list({ archived: true })).map((p) => p.id)).toEqual([second.id]);
        }));
    });

    describe('editing', () => {
      it('changes the name and description, leaving the key alone', () =>
        inA(async () => {
          const project = await make();

          const changed = await store.update(project.id, { name: 'New', description: 'Fresh' });
          expect(changed).toMatchObject({ name: 'New', description: 'Fresh', key: 'WEB' });

          const nameOnly = await store.update(project.id, { name: 'Newer' });
          expect(nameOnly).toMatchObject({ name: 'Newer', description: 'Fresh' });
        }));

      it('archives and restores, and repeating either is harmless', () =>
        inA(async () => {
          const project = await make();
          const at = new Date('2026-03-01T10:00:00Z');

          expect((await store.setArchived(project.id, at))?.archivedAt).toEqual(at);
          expect((await store.setArchived(project.id, at))?.archivedAt).toEqual(at);
          expect((await store.setArchived(project.id, null))?.archivedAt).toBeNull();
          expect((await store.setArchived(project.id, null))?.archivedAt).toBeNull();
        }));

      it('refuses every change to an archived project except restoring it', () =>
        inA(async () => {
          const project = await make();
          const column = project.columns[0]?.id ?? '';
          await store.setArchived(project.id, new Date());

          expect(await store.update(project.id, { name: 'X' })).toBeNull();
          expect(await store.addColumn(project.id, 'X', 0)).toBeNull();
          expect(await store.renameColumn(project.id, column, 'X', 0)).toBeNull();
          expect(await store.removeColumn(project.id, column)).toBeNull();
          expect(
            await store.reorderColumns(project.id, project.columns.map((c) => c.id).reverse(), 0),
          ).toBeNull();
          expect(await store.findById(project.id)).toMatchObject({
            name: project.name,
            columns: project.columns,
          });

          expect(await store.setArchived(project.id, null)).not.toBeNull();
          expect(await store.update(project.id, { name: 'Back' })).toMatchObject({ name: 'Back' });
        }));

      it('returns null for projects that do not exist', () =>
        inA(async () => {
          expect(await store.update(ctx.unknownId, { name: 'X' })).toBeNull();
          expect(await store.setArchived(ctx.unknownId, null)).toBeNull();
          expect(await store.update('not-an-id', { name: 'X' })).toBeNull();
        }));
    });

    describe('removing a column safely', () => {
      const first = (project: { columns: { id: string }[] }) => project.columns[0]?.id ?? '';

      it('refuses task numbers for a column that is not there', () =>
        inA(async () => {
          const one = await make('AAA');
          const two = await make('BBB');

          expect(await store.nextTaskNumber(one.id, ctx.unknownId)).toBeNull();
          expect(await store.nextTaskNumber(one.id, first(two))).toBeNull(); // another project's
          expect(await store.nextTaskNumber(one.id, 'not-an-id')).toBeNull();
          expect((await store.findById(one.id))?.taskCounter).toBe(0); // nothing was used up
        }));

      it('says whether a column still takes tasks', () =>
        inA(async () => {
          const one = await make('AAA');
          const two = await make('BBB');
          const gone = one.columns[2]?.id ?? '';
          await store.removeColumn(one.id, gone);

          expect(await store.columnAccepts(one.id, first(one))).toBe(true);
          expect(await store.columnAccepts(one.id, gone)).toBe(false);
          expect(await store.columnAccepts(one.id, first(two))).toBe(false);
          expect(await store.columnAccepts(ctx.unknownId, first(one))).toBe(false);
          expect(await store.columnAccepts('not-an-id', 'not-an-id')).toBe(false);
        }));

      it('does not tell one workspace about the columns of another', async () => {
        const project = await inA(() => make('AAA'));
        await inB(async () => {
          expect(await store.columnAccepts(project.id, first(project))).toBe(false);
          expect(await store.nextTaskNumber(project.id, first(project))).toBeNull();
        });
      });

      it('closes the column to new tasks while it is being checked, then opens it again if it has tasks', () =>
        inA(async () => {
          const project = await make();
          const column = project.columns[1]?.id ?? '';
          const seen: { number: number | null; accepts: boolean }[] = [];

          await expect(
            store.removeColumn(project.id, column, async () => {
              // A task being created at this very moment
              seen.push({
                number: await store.nextTaskNumber(project.id, column),
                accepts: await store.columnAccepts(project.id, column),
              });
              return false; // ...and one that was already there
            }),
          ).rejects.toBeInstanceOf(ColumnNotEmptyError);

          expect(seen).toEqual([{ number: null, accepts: false }]);
          // Nothing changed, and the column works again
          const after = await store.findById(project.id);
          expect(after?.columns).toEqual(project.columns);
          expect(after?.columnsRev).toBe(0);
          expect(await store.columnAccepts(project.id, column)).toBe(true);
          expect(await store.nextTaskNumber(project.id, column)).toBe(1);
        }));

      it('leaves other columns open to tasks meanwhile', () =>
        inA(async () => {
          const project = await make();
          const other = first(project);
          let number: number | null = null;

          await store.removeColumn(project.id, project.columns[1]?.id ?? '', async () => {
            number = await store.nextTaskNumber(project.id, other);
            return true;
          });

          expect(number).toBe(1);
        }));

      it('takes the mark off again when the check fails', () =>
        inA(async () => {
          const project = await make();
          const column = project.columns[1]?.id ?? '';

          await expect(
            store.removeColumn(project.id, column, () => Promise.reject(new Error('boom'))),
          ).rejects.toThrow('boom');

          expect(await store.columnAccepts(project.id, column)).toBe(true);
          expect((await store.removeColumn(project.id, column))?.columns).toHaveLength(2);
        }));

      it('allows one removal at a time per project', () =>
        inA(async () => {
          const project = await make();
          const [one, two] = [project.columns[0]?.id ?? '', project.columns[1]?.id ?? ''];
          let second: unknown = 'not asked';

          const result = await store.removeColumn(project.id, one, async () => {
            second = await store.removeColumn(project.id, two);
            return true;
          });

          expect(second).toBeNull();
          expect(result?.columns.map((c) => c.id)).toEqual([two, project.columns[2]?.id]);
          // ...and afterwards the other one can go
          expect((await store.removeColumn(project.id, two))?.columns).toHaveLength(1);
        }));

      it('removes the column and clears the mark when it is empty', () =>
        inA(async () => {
          const project = await make();
          const column = project.columns[2]?.id ?? '';

          const done = await store.removeColumn(project.id, column, async () => true);

          expect(done?.columns.map((c) => c.id)).toEqual(
            project.columns.slice(0, 2).map((c) => c.id),
          );
          expect(done?.columnsRev).toBe(1);
          expect(await store.columnAccepts(project.id, column)).toBe(false);
          expect(await store.nextTaskNumber(project.id, first(project))).toBe(1);
        }));

      it('ignores a mark left behind long ago, as after a crash', () =>
        inA(async () => {
          const project = await make();
          const column = project.columns[1]?.id ?? '';
          let stuck = false;

          // The "crash": the check never returns, we just look at what the store allows meanwhile
          await store
            .removeColumn(project.id, column, async () => {
              await ctx.expireRemovalMarks();
              stuck = (await store.nextTaskNumber(project.id, column)) === null;
              return false;
            })
            .catch(() => undefined);

          expect(stuck).toBe(false); // the stale mark no longer blocked creating tasks
        }));
    });

    describe('task numbers', () => {
      it('counts up from 1, separately for each project', () =>
        inA(async () => {
          const first = await make('AAA');
          const second = await make('BBB');

          expect(await store.nextTaskNumber(first.id, first.columns[0]?.id ?? '')).toBe(1);
          expect(await store.nextTaskNumber(first.id, first.columns[0]?.id ?? '')).toBe(2);
          expect(await store.nextTaskNumber(second.id, second.columns[0]?.id ?? '')).toBe(1);
          expect(await store.nextTaskNumber(first.id, first.columns[0]?.id ?? '')).toBe(3);
          expect((await store.findById(first.id))?.taskCounter).toBe(3);
        }));

      it('never gives two callers the same number', () =>
        inA(async () => {
          const project = await make();

          const numbers = await Promise.all(
            Array.from({ length: 25 }, () =>
              store.nextTaskNumber(project.id, project.columns[0]?.id ?? ''),
            ),
          );

          expect(new Set(numbers).size).toBe(25);
          expect([...numbers].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
            Array.from({ length: 25 }, (_, i) => i + 1),
          );
        }));

      it('gives no number for an unknown, archived or other workspace project', async () => {
        const project = await inA(() => make());
        await inA(async () => {
          expect(await store.nextTaskNumber(ctx.unknownId, ctx.unknownId)).toBeNull();
          expect(await store.nextTaskNumber('not-an-id', 'nor-this')).toBeNull();
        });
        await inB(async () => {
          expect(await store.nextTaskNumber(project.id, project.columns[0]?.id ?? '')).toBeNull();
        });
        await inA(async () => {
          await store.setArchived(project.id, new Date());
          expect(await store.nextTaskNumber(project.id, project.columns[0]?.id ?? '')).toBeNull();
          await store.setArchived(project.id, null);
          expect(await store.nextTaskNumber(project.id, project.columns[0]?.id ?? '')).toBe(1); // nothing was used up
        });
      });
    });

    describe('columns', () => {
      it('adds a column at the end', () =>
        inA(async () => {
          const project = await make();

          const changed = await store.addColumn(project.id, 'Review', 0);

          expect(changed?.columns.map((c) => c.name)).toEqual([...NAMES, 'Review']);
          expect(changed?.columnsRev).toBe(1);
          // The existing columns keep their ids
          expect(changed?.columns.slice(0, 3)).toEqual(project.columns);
        }));

      it('renames one column without disturbing the others', () =>
        inA(async () => {
          const project = await make();
          const target = project.columns[1];

          const changed = await store.renameColumn(project.id, target?.id ?? '', 'Doing', 0);

          expect(changed?.columns.map((c) => c.name)).toEqual(['To do', 'Doing', 'Done']);
          expect(changed?.columns[1]?.id).toBe(target?.id);
          expect(changed?.columnsRev).toBe(1); // a rename is a change of the columns too
        }));

      it('refuses to add or rename on an out-of-date view of the columns', () =>
        inA(async () => {
          const project = await make();
          await store.addColumn(project.id, 'Review', 0); // someone else got there first

          expect(await store.addColumn(project.id, 'Late', 0)).toBeNull();
          expect(
            await store.renameColumn(project.id, project.columns[0]?.id ?? '', 'Late', 0),
          ).toBeNull();
          const after = await store.findById(project.id);
          expect(after?.columns.map((c) => c.name)).toEqual([...NAMES, 'Review']);
          expect(after?.columnsRev).toBe(1);

          expect((await store.addColumn(project.id, 'Fresh', 1))?.columns).toHaveLength(5);
        }));

      it('returns null when renaming a column that is not in the project', () =>
        inA(async () => {
          const project = await make();
          expect(await store.renameColumn(project.id, ctx.unknownId, 'X', 0)).toBeNull();
          expect(await store.renameColumn(project.id, 'not-an-id', 'X', 0)).toBeNull();
        }));

      it('removes a column, and refuses to remove the last one', () =>
        inA(async () => {
          const project = await make();
          const [todo, doing, done] = project.columns;

          const one = await store.removeColumn(project.id, doing?.id ?? '');
          expect(one?.columns.map((c) => c.name)).toEqual(['To do', 'Done']);
          expect(one?.columnsRev).toBe(1);

          const two = await store.removeColumn(project.id, todo?.id ?? '');
          expect(two?.columns.map((c) => c.id)).toEqual([done?.id]);

          // The last column stays
          expect(await store.removeColumn(project.id, done?.id ?? '')).toBeNull();
          expect((await store.findById(project.id))?.columns).toHaveLength(1);
        }));

      it("cannot remove a column that is not in this project (or is another project's)", () =>
        inA(async () => {
          const first = await make('AAA');
          const second = await make('BBB');

          expect(await store.removeColumn(first.id, second.columns[0]?.id ?? '')).toBeNull();
          expect((await store.findById(first.id))?.columns).toEqual(first.columns);
        }));

      it('reorders columns while nothing else changed', () =>
        inA(async () => {
          const project = await make();
          const ids = project.columns.map((c) => c.id);

          const changed = await store.reorderColumns(
            project.id,
            [ids[2] ?? '', ids[0] ?? '', ids[1] ?? ''],
            0,
          );

          expect(changed?.columns.map((c) => c.name)).toEqual(['Done', 'To do', 'In progress']);
          expect(changed?.columns.map((c) => c.id)).toEqual([ids[2], ids[0], ids[1]]);
          expect(changed?.columnsRev).toBe(1);
        }));

      it('refuses a reorder based on an out-of-date view', () =>
        inA(async () => {
          const project = await make();
          const ids = project.columns.map((c) => c.id);
          await store.addColumn(project.id, 'Review', 0); // someone else changes the board

          expect(await store.reorderColumns(project.id, [...ids].reverse(), 0)).toBeNull();
          expect((await store.findById(project.id))?.columns.map((c) => c.name)).toEqual([
            ...NAMES,
            'Review',
          ]);
        }));

      it('refuses a reorder when someone else already reordered (same columns, new order)', () =>
        inA(async () => {
          const project = await make();
          const ids = project.columns.map((c) => c.id);
          const mine = [ids[1] ?? '', ids[0] ?? '', ids[2] ?? ''];
          const theirs = [ids[2] ?? '', ids[1] ?? '', ids[0] ?? ''];

          // Both people looked at revision 0; the first write wins, the second is refused
          expect(await store.reorderColumns(project.id, theirs, 0)).not.toBeNull();
          expect(await store.reorderColumns(project.id, mine, 0)).toBeNull();
          expect((await store.findById(project.id))?.columns.map((c) => c.id)).toEqual(theirs);
        }));

      it('refuses a reorder that drops, repeats or invents a column', () =>
        inA(async () => {
          const project = await make();
          const [a, b, c] = project.columns.map((col) => col.id);

          expect(await store.reorderColumns(project.id, [a ?? '', b ?? ''], 0)).toBeNull();
          expect(await store.reorderColumns(project.id, [a ?? '', a ?? '', b ?? ''], 0)).toBeNull();
          expect(
            await store.reorderColumns(project.id, [a ?? '', b ?? '', ctx.unknownId], 0),
          ).toBeNull();
          expect((await store.findById(project.id))?.columns.map((col) => col.id)).toEqual([
            a,
            b,
            c,
          ]);
        }));
    });
  });
}
