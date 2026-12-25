import { beforeEach, describe, expect, it } from 'vitest';
import { TenantContextError, runWithTenant } from '../tenancy/context.js';
import type { CommentStore } from '../comments/store.js';

export interface CommentContractContext {
  store: CommentStore;
  tenantA: string;
  tenantB: string;
  user: string;
  /** Makes a new id in the right format for this store (for tasks, comments, users) */
  newId: () => string;
}

/**
 * The behaviour every CommentStore must have. Runs against the in-memory store always, and
 * against the real MongoDB store (with the real tenant plugin) when TEST_MONGODB_URI is set.
 */
export function describeCommentStoreContract(
  name: string,
  setup: () => Promise<CommentContractContext>,
) {
  describe(`${name} follows the CommentStore contract`, () => {
    let ctx: CommentContractContext;
    let store: CommentStore;
    let task: string;

    beforeEach(async () => {
      ctx = await setup();
      store = ctx.store;
      task = ctx.newId();
    });

    const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
      runWithTenant({ tenantId, userId: ctx.user, role: 'owner' }, fn);
    const inA = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantA, fn);
    const inB = <T>(fn: () => Promise<T>) => asTenant(ctx.tenantB, fn);

    const say = (body: string, taskId = task) => store.create({ taskId, authorId: ctx.user, body });
    const bodies = async (options: { offset?: number; limit?: number; taskId?: string } = {}) =>
      (
        await store.list({
          taskId: options.taskId ?? task,
          offset: options.offset ?? 0,
          limit: options.limit ?? 50,
        })
      ).map((c) => c.body);

    it('creates a comment, not yet edited, in the current workspace', () =>
      inA(async () => {
        const comment = await say('Looks good');

        expect(comment).toMatchObject({
          taskId: task,
          authorId: ctx.user,
          body: 'Looks good',
          editedAt: null,
          tenantId: ctx.tenantA,
        });
        expect(comment.createdAt).toBeInstanceOf(Date);
        expect(await store.findById(task, comment.id)).toEqual(comment);
      }));

    it('lists one task’s comments oldest first, with paging and a total', () =>
      inA(async () => {
        for (const body of ['one', 'two', 'three', 'four', 'five']) await say(body);
        const elsewhere = ctx.newId(); // another task
        await say('elsewhere', elsewhere);

        expect(await bodies()).toEqual(['one', 'two', 'three', 'four', 'five']);
        expect(await bodies({ limit: 2 })).toEqual(['one', 'two']);
        expect(await bodies({ offset: 2, limit: 2 })).toEqual(['three', 'four']);
        expect(await bodies({ offset: 4, limit: 2 })).toEqual(['five']);
        expect(await bodies({ offset: 9 })).toEqual([]);
        expect(await store.count(task)).toBe(5);
        expect(await store.count(elsewhere)).toBe(1);
        expect(await store.count(ctx.newId())).toBe(0);
        expect(await store.count('not-an-id')).toBe(0);
        expect(await bodies({ taskId: 'not-an-id' })).toEqual([]);
      }));

    it('finds a comment only through its own task', () =>
      inA(async () => {
        const comment = await say('Mine');

        expect(await store.findById(ctx.newId(), comment.id)).toBeNull(); // another task
        expect(await store.findById(task, ctx.newId())).toBeNull();
        expect(await store.findById(task, 'not-an-id')).toBeNull();
        expect(await store.findById('not-an-id', comment.id)).toBeNull();
      }));

    it('changes the text and stamps the edit time', () =>
      inA(async () => {
        const comment = await say('Frist post');
        const at = new Date('2026-03-01T10:00:00Z');

        const edited = await store.updateBody(task, comment.id, 'First post', at);

        expect(edited).toMatchObject({ body: 'First post', editedAt: at, authorId: ctx.user });
        expect(edited?.createdAt).toEqual(comment.createdAt);
        expect(await store.updateBody(ctx.newId(), comment.id, 'X', at)).toBeNull();
        expect(await store.updateBody(task, ctx.newId(), 'X', at)).toBeNull();
        expect((await store.findById(task, comment.id))?.body).toBe('First post');
      }));

    it('deletes one comment once, and only through its own task', () =>
      inA(async () => {
        const comment = await say('Delete me');

        expect(await store.delete(ctx.newId(), comment.id)).toBe(false);
        expect(await store.delete(task, comment.id)).toBe(true);
        expect(await store.delete(task, comment.id)).toBe(false);
        expect(await store.delete(task, 'not-an-id')).toBe(false);
        expect(await store.findById(task, comment.id)).toBeNull();
      }));

    it('deletes all the comments of a task and no others', () =>
      inA(async () => {
        const other = ctx.newId();
        await say('a');
        await say('b');
        await say('keep', other);

        await store.deleteByTask(task);
        await store.deleteByTask('not-an-id');

        expect(await store.count(task)).toBe(0);
        expect(await bodies({ taskId: other })).toEqual(['keep']);
      }));

    it("cannot see, change or delete another workspace's comments", async () => {
      const comment = await inA(() => say('Private'));

      await inB(async () => {
        expect(await store.findById(task, comment.id)).toBeNull();
        expect(await bodies()).toEqual([]);
        expect(await store.count(task)).toBe(0);
        expect(await store.updateBody(task, comment.id, 'Hijacked', new Date())).toBeNull();
        expect(await store.delete(task, comment.id)).toBe(false);
        await store.deleteByTask(task);
      });

      expect(await inA(() => store.findById(task, comment.id))).toEqual(comment);
    });

    it('fails closed when no workspace is in scope', async () => {
      await expect(say('x')).rejects.toBeInstanceOf(TenantContextError);
      await expect(store.count(task)).rejects.toBeInstanceOf(TenantContextError);
      await expect(store.list({ taskId: task, offset: 0, limit: 5 })).rejects.toBeInstanceOf(
        TenantContextError,
      );
      await expect(store.deleteByTask(task)).rejects.toBeInstanceOf(TenantContextError);
    });
  });
}
