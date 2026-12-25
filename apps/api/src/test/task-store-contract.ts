import { beforeEach, describe, expect, it } from 'vitest';
import { TenantContextError, runWithTenant } from '../tenancy/context.js';
import type { TaskRecord, TaskStore } from '../tasks/store.js';

export interface TaskContractContext {
  store: TaskStore;
  /** Two workspaces and a user, with ids in the right format for this store */
  tenantA: string;
  tenantB: string;
  user: string;
  /** Makes a new id in the right format for this store (for projects, columns, users) */
  newId: () => string;
}

/**
 * The behaviour every TaskStore must have. Runs against the in-memory store always, and
 * against the real MongoDB store (with the real tenant plugin) when TEST_MONGODB_URI is set.
 */
export function describeTaskStoreContract(name: string, setup: () => Promise<TaskContractContext>) {
  describe(`${name} follows the TaskStore contract`, () => {
    let ctx: TaskContractContext;
    let store: TaskStore;
    let project: string;
    let todo: string;
    let done: string;

    beforeEach(async () => {
      ctx = await setup();
      store = ctx.store;
      project = ctx.newId();
      todo = ctx.newId();
      done = ctx.newId();
    });

    const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
      runWithTenant({ tenantId, userId: ctx.user, role: 'owner' }, fn);
    const inA = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantA, fn);
    const inB = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantB, fn);

    let counter = 0;
    const make = (overrides: Partial<Parameters<TaskStore['create']>[0]> = {}) => {
      counter += 1;
      return store.create({
        projectId: project,
        number: counter,
        columnId: todo,
        position: counter * 1000,
        title: `Task ${counter}`,
        description: '',
        assigneeId: null,
        priority: 'none',
        dueDate: null,
        labelIds: [],
        createdBy: ctx.user,
        ...overrides,
      });
    };
    beforeEach(() => {
      counter = 0;
    });
    const numbers = (tasks: TaskRecord[]) => tasks.map((t) => t.number);

    describe('creating and finding', () => {
      it('stores every field and stamps the workspace and times', () =>
        inA(async () => {
          const assignee = ctx.newId();
          const task = await make({
            title: 'Fix login',
            description: 'It breaks',
            assigneeId: assignee,
            priority: 'high',
            dueDate: '2026-03-01',
          });

          expect(task).toMatchObject({
            projectId: project,
            number: 1,
            title: 'Fix login',
            description: 'It breaks',
            columnId: todo,
            position: 1000,
            assigneeId: assignee,
            priority: 'high',
            dueDate: '2026-03-01',
            labelIds: [],
            createdBy: ctx.user,
            tenantId: ctx.tenantA,
          });
          expect(task.createdAt).toBeInstanceOf(Date);
          expect(task.updatedAt).toBeInstanceOf(Date);
          expect(await store.findById(project, task.id)).toEqual(task);
        }));

      it('refuses a repeated number within a project, but allows it in another project', () =>
        inA(async () => {
          await make({ number: 7 });
          await expect(make({ number: 7 })).rejects.toThrow();
          await expect(make({ number: 7, projectId: ctx.newId() })).resolves.toMatchObject({
            number: 7,
          });
        }));

      it('finds a task only through its own project', () =>
        inA(async () => {
          const task = await make();

          expect(await store.findById(ctx.newId(), task.id)).toBeNull(); // another project
          expect(await store.findById(project, ctx.newId())).toBeNull(); // unknown task
          expect(await store.findById(project, 'not-an-id')).toBeNull();
          expect(await store.findById('not-an-id', task.id)).toBeNull();
        }));
    });

    describe('workspace isolation', () => {
      it("cannot see, change, move or delete another workspace's task", async () => {
        const task = await inA(() => make());

        await inB(async () => {
          expect(await store.findById(project, task.id)).toBeNull();
          expect(await store.list({ projectId: project, filter: {}, limit: 50 })).toEqual([]);
          expect(await store.listColumn(project, todo)).toEqual([]);
          expect(await store.countInColumn(project, todo)).toBe(0);
          expect(await store.countInProject(project)).toBe(0);
          expect(await store.update(project, task.id, { title: 'Hijacked' })).toBeNull();
          expect(await store.place(project, task.id, { columnId: done, position: 1 })).toBeNull();
          expect(await store.delete(project, task.id)).toBe(false);
          await store.setPositions(project, todo, [{ taskId: task.id, position: 9 }]);
        });

        expect(await inA(() => store.findById(project, task.id))).toEqual(task);
      });

      it('allows the same project-and-number pair in two workspaces', async () => {
        await inA(() => make({ number: 1 }));
        await expect(inB(() => make({ number: 1 }))).resolves.toMatchObject({
          tenantId: ctx.tenantB,
        });
      });

      it('fails closed when no workspace is in scope', async () => {
        await expect(
          store.list({ projectId: project, filter: {}, limit: 5 }),
        ).rejects.toBeInstanceOf(TenantContextError);
        await expect(make()).rejects.toBeInstanceOf(TenantContextError);
        await expect(store.findById(project, ctx.newId())).rejects.toBeInstanceOf(
          TenantContextError,
        );
        await expect(store.countInColumn(project, todo)).rejects.toBeInstanceOf(TenantContextError);
        await expect(store.countInProject(project)).rejects.toBeInstanceOf(TenantContextError);
      });
    });

    describe('counting', () => {
      it('counts a project’s tasks in all its columns, and only that project’s', () =>
        inA(async () => {
          const other = ctx.newId();
          await make({ columnId: todo });
          await make({ columnId: done });
          await make({ projectId: other, number: 1 });

          expect(await store.countInProject(project)).toBe(2);
          expect(await store.countInProject(other)).toBe(1);
          expect(await store.countInProject(ctx.newId())).toBe(0);
          expect(await store.countInProject('not-an-id')).toBe(0);
        }));
    });

    describe('listing', () => {
      it('lists one project in number order, with paging', () =>
        inA(async () => {
          for (let i = 0; i < 5; i++) await make();
          await make({ projectId: ctx.newId(), number: 1 }); // another project's task

          const all = await store.list({ projectId: project, filter: {}, limit: 50 });
          expect(numbers(all)).toEqual([1, 2, 3, 4, 5]);

          const first = await store.list({ projectId: project, filter: {}, limit: 2 });
          const next = await store.list({
            projectId: project,
            filter: {},
            afterNumber: 2,
            limit: 2,
          });
          const rest = await store.list({
            projectId: project,
            filter: {},
            afterNumber: 4,
            limit: 2,
          });
          expect(numbers(first)).toEqual([1, 2]);
          expect(numbers(next)).toEqual([3, 4]);
          expect(numbers(rest)).toEqual([5]);
        }));

      it('filters by column, assignee, priority and due date', () =>
        inA(async () => {
          const ann = ctx.newId();
          const bob = ctx.newId();
          await make({ columnId: todo, assigneeId: ann, priority: 'high', dueDate: '2026-03-01' }); // 1
          await make({ columnId: done, assigneeId: bob, priority: 'low', dueDate: '2026-04-01' }); // 2
          await make({ columnId: todo, assigneeId: null, priority: 'high', dueDate: null }); // 3
          await make({ columnId: done, assigneeId: ann, priority: 'none', dueDate: '2026-03-01' }); // 4

          const find = async (filter: Parameters<TaskStore['list']>[0]['filter']) =>
            numbers(await store.list({ projectId: project, filter, limit: 50 }));

          expect(await find({ columnId: done })).toEqual([2, 4]);
          expect(await find({ assigneeId: ann })).toEqual([1, 4]);
          expect(await find({ assigneeId: null })).toEqual([3]);
          expect(await find({ priority: 'high' })).toEqual([1, 3]);
          expect(await find({ dueBefore: '2026-03-01' })).toEqual([1, 4]); // on or before; no date never matches
          expect(await find({ dueBefore: '2026-12-31' })).toEqual([1, 2, 4]);
          expect(await find({ columnId: todo, priority: 'high', assigneeId: ann })).toEqual([1]);
          expect(await find({ columnId: 'not-an-id' })).toEqual([]);
          expect(await find({ assigneeId: 'not-an-id' })).toEqual([]);
        }));

      it('lists a column top to bottom, breaking position ties by number', () =>
        inA(async () => {
          await make({ position: 3000 }); // 1
          await make({ position: 1000 }); // 2
          // 4 and 3 share a position and are inserted in the opposite order from their numbers,
          // so only a real tie-break by number (not insertion order) puts 3 before 4
          await make({ number: 4, position: 2000 });
          await make({ number: 3, position: 2000 });
          await make({ number: 5, columnId: done, position: 1 }); // a different column

          expect(numbers(await store.listColumn(project, todo))).toEqual([2, 3, 4, 1]);
          expect(numbers(await store.listColumn(project, done))).toEqual([5]);
          expect(await store.countInColumn(project, todo)).toBe(4);
          expect(await store.countInColumn(project, done)).toBe(1);
          expect(await store.countInColumn(project, ctx.newId())).toBe(0);
          expect(await store.countInColumn(project, 'not-an-id')).toBe(0);
        }));
    });

    describe('changing', () => {
      it('changes only the fields given, and null clears the assignee and due date', () =>
        inA(async () => {
          const person = ctx.newId();
          const task = await make({ assigneeId: person, dueDate: '2026-03-01', priority: 'low' });

          const renamed = await store.update(project, task.id, { title: 'New title' });
          expect(renamed).toMatchObject({
            title: 'New title',
            assigneeId: person,
            dueDate: '2026-03-01',
            priority: 'low',
          });

          const cleared = await store.update(project, task.id, { assigneeId: null, dueDate: null });
          expect(cleared).toMatchObject({ assigneeId: null, dueDate: null, title: 'New title' });

          const more = await store.update(project, task.id, {
            priority: 'urgent',
            description: 'd',
          });
          expect(more).toMatchObject({ priority: 'urgent', description: 'd' });
        }));

      it('returns null for a task that is not in this project', () =>
        inA(async () => {
          const task = await make();
          expect(await store.update(ctx.newId(), task.id, { title: 'X' })).toBeNull();
          expect(await store.update(project, ctx.newId(), { title: 'X' })).toBeNull();
          expect(await store.update(project, 'not-an-id', { title: 'X' })).toBeNull();
          expect((await store.findById(project, task.id))?.title).toBe(task.title);
        }));

      it('places a task in a column at a position', () =>
        inA(async () => {
          const task = await make();

          const moved = await store.place(project, task.id, { columnId: done, position: 250.5 });

          expect(moved).toMatchObject({ columnId: done, position: 250.5, number: task.number });
          expect(await store.countInColumn(project, todo)).toBe(0);
          expect(
            await store.place(ctx.newId(), task.id, { columnId: done, position: 1 }),
          ).toBeNull();
          expect(
            await store.place(project, ctx.newId(), { columnId: done, position: 1 }),
          ).toBeNull();
        }));

      it('re-spaces several tasks of one column without touching other columns', () =>
        inA(async () => {
          const a = await make({ position: 1000 });
          const b = await make({ position: 1000.0001 });
          const other = await make({ columnId: done, position: 5 });

          await store.setPositions(project, todo, [
            { taskId: a.id, position: 1000 },
            { taskId: b.id, position: 2000 },
            { taskId: other.id, position: 99 }, // not in this column: ignored
          ]);

          expect((await store.findById(project, b.id))?.position).toBe(2000);
          expect((await store.findById(project, other.id))?.position).toBe(5);
        }));
    });

    describe('labels', () => {
      it('stores the labels of a task and returns them in the order given', () =>
        inA(async () => {
          const [x, y] = [ctx.newId(), ctx.newId()];

          const task = await make({ labelIds: [y, x] });

          expect(task.labelIds).toEqual([y, x]);
          expect((await store.findById(project, task.id))?.labelIds).toEqual([y, x]);
          expect((await make()).labelIds).toEqual([]);
        }));

      it('replaces the whole list on update, and an empty list clears it', () =>
        inA(async () => {
          const [x, y, z] = [ctx.newId(), ctx.newId(), ctx.newId()];
          const task = await make({ labelIds: [x] });

          expect((await store.update(project, task.id, { labelIds: [y, z] }))?.labelIds).toEqual([
            y,
            z,
          ]);
          expect((await store.update(project, task.id, { title: 'Renamed' }))?.labelIds).toEqual([
            y,
            z,
          ]);
          expect((await store.update(project, task.id, { labelIds: [] }))?.labelIds).toEqual([]);
        }));

      it('lists only the tasks that carry a label', () =>
        inA(async () => {
          const [bug, ui] = [ctx.newId(), ctx.newId()];
          await make({ labelIds: [bug] }); // 1
          await make({ labelIds: [bug, ui] }); // 2
          await make({ labelIds: [ui] }); // 3
          await make(); // 4

          const find = async (labelId: string) =>
            numbers(await store.list({ projectId: project, filter: { labelId }, limit: 50 }));

          expect(await find(bug)).toEqual([1, 2]);
          expect(await find(ui)).toEqual([2, 3]);
          expect(await find(ctx.newId())).toEqual([]);
          expect(await find('not-an-id')).toEqual([]);
        }));

      it('takes a deleted label off every task of the workspace, and nothing else', async () => {
        const [gone, kept] = [ctx.newId(), ctx.newId()];
        const otherProject = ctx.newId();
        const inThis = await inA(() => make({ labelIds: [gone, kept] }));
        const inOther = await inA(() =>
          make({ projectId: otherProject, number: 1, labelIds: [gone] }),
        );
        const without = await inA(() => make());
        const foreign = await inB(() => make({ labelIds: [gone] }));

        await inA(() => store.removeLabelFromAll(gone));
        await inA(() => store.removeLabelFromAll('not-an-id'));

        expect((await inA(() => store.findById(project, inThis.id)))?.labelIds).toEqual([kept]);
        expect((await inA(() => store.findById(otherProject, inOther.id)))?.labelIds).toEqual([]);
        expect((await inA(() => store.findById(project, without.id)))?.labelIds).toEqual([]);
        // Another workspace's tasks are none of our business, even with the same id
        expect((await inB(() => store.findById(project, foreign.id)))?.labelIds).toEqual([gone]);
      });
    });

    describe('deleting', () => {
      it('deletes a task once, and reports false when it is already gone', () =>
        inA(async () => {
          const task = await make();

          expect(await store.delete(project, task.id)).toBe(true);
          expect(await store.findById(project, task.id)).toBeNull();
          expect(await store.delete(project, task.id)).toBe(false);
          expect(await store.delete(project, 'not-an-id')).toBe(false);
        }));

      it('does not delete a task through a different project', () =>
        inA(async () => {
          const task = await make();
          expect(await store.delete(ctx.newId(), task.id)).toBe(false);
          expect(await store.findById(project, task.id)).not.toBeNull();
        }));
    });
  });
}
