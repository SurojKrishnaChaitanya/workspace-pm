import type { Project, ProjectResponse, Task, TaskListResponse, TaskResponse } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWithTenant } from '../tenancy/context.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

/**
 * Two people at once: one removes a column, another adds or moves a task into it. Whatever the
 * order, the board must never end up with a task in a column that no longer exists. The races
 * are forced here by wrapping the store, so each ordering is tested on purpose, not by luck.
 */
describe('removing a column while tasks are being put into it', () => {
  let w: WorkspaceFixture;
  let project: Project;
  let todo: string;
  let doing: string;
  const tasksUrl = () => `/api/w/acme/projects/${project.id}/tasks`;
  const ctx = () => ({
    tenantId: w.workspaceId,
    userId: w.id('owner@example.com'),
    role: 'owner' as const,
  });
  const inWorkspace = <T>(fn: () => Promise<T>) => runWithTenant(ctx(), fn);

  beforeEach(async () => {
    w = await setupWorkspace();
    project = (
      (await (
        await w.owner.post('/api/w/acme/projects', { name: 'Web', key: 'WEB' })
      ).json()) as ProjectResponse
    ).project;
    todo = project.columns[0]?.id ?? '';
    doing = project.columns[1]?.id ?? '';
  });
  afterEach(async () => {
    await w.close();
  });

  const allTasks = async () =>
    ((await (await w.owner.get(`${tasksUrl()}?limit=200`)).json()) as TaskListResponse).tasks;
  const columnIds = async () =>
    (
      (await (await w.owner.get(`/api/w/acme/projects/${project.id}`)).json()) as ProjectResponse
    ).project.columns.map((c) => c.id);

  /** Lets a step run only when released; and tells when it was reached. */
  function gate() {
    let release: () => void = () => undefined;
    let reach: () => void = () => undefined;
    const open = new Promise<void>((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (reach = resolve));
    return { open, release, reached, reach };
  }

  it('refuses a task for a column that was removed before the task was written, and leaves no task behind', async () => {
    const store = w.auth.taskStore;
    const original = store.create.bind(store);
    store.create = async (input) => {
      // The removal finishes between "number handed out" and "task written"
      await inWorkspace(() => w.auth.projectStore.removeColumn(project.id, input.columnId));
      return original(input);
    };

    const res = await w.owner.post(tasksUrl(), { title: 'Late', columnId: doing });

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(
      /column was just removed/,
    );
    expect(await allTasks()).toEqual([]);
    expect(await columnIds()).not.toContain(doing);
  });

  it('refuses a task while the column is being removed, and the removal then goes through', async () => {
    const check = gate();
    const removal = inWorkspace(() =>
      w.auth.projectStore.removeColumn(project.id, doing, async () => {
        check.reach();
        await check.open;
        return (await w.auth.taskStore.countInColumn(project.id, doing)) === 0;
      }),
    );
    await check.reached; // the column is marked now

    const res = await w.owner.post(tasksUrl(), { title: 'Too late', columnId: doing });
    check.release();

    expect(res.status).toBe(409);
    expect((await removal)?.columns.map((c) => c.id)).not.toContain(doing);
    expect(await allTasks()).toEqual([]);
  });

  it('takes its own task back out when the column was marked after its number but before its insert', async () => {
    const check = gate();
    let removal: ReturnType<typeof w.auth.projectStore.removeColumn> | undefined;
    const store = w.auth.taskStore;
    const original = store.create.bind(store);
    store.create = async (input) => {
      // The service already has its number. Now someone starts removing the column...
      removal = inWorkspace(() =>
        w.auth.projectStore.removeColumn(project.id, doing, async () => {
          check.reach();
          await check.open;
          return (await w.auth.taskStore.countInColumn(project.id, doing)) === 0;
        }),
      );
      await check.reached;
      // ...and only then is the task written
      return original(input);
    };

    const res = await w.owner.post(tasksUrl(), { title: 'In flight', columnId: doing });
    check.release();

    expect(res.status).toBe(409); // it noticed the mark and took its task back out
    expect((await removal)?.columns.map((c) => c.id)).not.toContain(doing); // so the removal could go on
    expect(await allTasks()).toEqual([]);
  });

  it('keeps a column that still has a task, and says how many', async () => {
    await w.owner.post(tasksUrl(), { title: 'Stays', columnId: doing });

    const res = await w.owner.delete(`/api/w/acme/projects/${project.id}/columns/${doing}`);

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(
      /still has 1 task/,
    );
    expect(await columnIds()).toContain(doing);
    // and the column takes tasks again afterwards
    expect((await w.owner.post(tasksUrl(), { title: 'Another', columnId: doing })).status).toBe(
      201,
    );
  });

  it('puts a moved task back when its new column was removed meanwhile', async () => {
    const created = (
      (await (
        await w.owner.post(tasksUrl(), { title: 'Mover', columnId: todo })
      ).json()) as TaskResponse
    ).task;
    const store = w.auth.taskStore;
    const original = store.place.bind(store);
    store.place = async (projectId, taskId, where) => {
      const moved = await original(projectId, taskId, where);
      if (where.columnId === doing) {
        // The column is removed right after the task landed in it
        await inWorkspace(() => w.auth.projectStore.removeColumn(project.id, doing));
      }
      return moved;
    };

    const res = await w.owner.post(`${tasksUrl()}/${created.id}/move`, { columnId: doing });

    expect(res.status).toBe(409);
    const after = (await allTasks()) as Task[];
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: created.id, columnId: todo });
  });
});
