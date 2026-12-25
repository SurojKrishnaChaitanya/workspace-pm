import type {
  LabelListResponse,
  Project,
  ProjectResponse,
  Task,
  TaskListResponse,
  TaskResponse,
} from '@app/shared';
import { MAX_COLUMNS } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

/**
 * Many people at once. Every request below is sent in the same instant (Promise.all), and the
 * checks are about what must hold whatever the order: no duplicates, no lost items, no server
 * errors, and every answer is either "done" or a clear "someone else got there first".
 */
describe('many requests at the same time', () => {
  let w: WorkspaceFixture;
  let project: Project;
  const projectUrl = () => `/api/w/acme/projects/${project.id}`;
  const tasksUrl = () => `${projectUrl()}/tasks`;
  const statuses = (responses: Response[]) => responses.map((r) => r.status).sort();
  const count = (list: number[], value: number) => list.filter((n) => n === value).length;

  beforeEach(async () => {
    w = await setupWorkspace();
    project = (
      (await (
        await w.owner.post('/api/w/acme/projects', { name: 'Web', key: 'WEB' })
      ).json()) as ProjectResponse
    ).project;
  });
  afterEach(async () => {
    await w.close();
  });

  const allTasks = async () =>
    ((await (await w.owner.get(`${tasksUrl()}?limit=200`)).json()) as TaskListResponse).tasks;
  const taskOf = async (res: Response) => ((await res.json()) as TaskResponse).task;

  it('gives 30 tasks created together 30 different numbers', async () => {
    const responses = await Promise.all(
      Array.from({ length: 30 }, (_, i) => w.owner.post(tasksUrl(), { title: `Task ${i}` })),
    );

    expect(statuses(responses)).toEqual(Array(30).fill(201));
    const tasks = await allTasks();
    expect(tasks).toHaveLength(30);
    expect(tasks.map((t) => t.number).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 30 }, (_, i) => i + 1),
    );
    expect(new Set(tasks.map((t) => t.ref)).size).toBe(30);
  });

  it('keeps every task exactly once when many are moved into the same column', async () => {
    const created = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        w.owner.post(tasksUrl(), { title: `T${i}` }).then(taskOf),
      ),
    );
    const done = project.columns[2]?.id ?? '';

    const moves = await Promise.all(
      created.map((t) => w.owner.post(`${tasksUrl()}/${t.id}/move`, { columnId: done })),
    );

    expect(statuses(moves)).toEqual(Array(12).fill(200));
    const inDone = (await allTasks()).filter((t) => t.columnId === done);
    expect(inDone).toHaveLength(12);
    expect(new Set(inDone.map((t) => t.id)).size).toBe(12);
  });

  it('puts a task that is moved two ways at once in exactly one place', async () => {
    const task = await w.owner.post(tasksUrl(), { title: 'Contested' }).then(taskOf);
    const [todo, doing, done] = project.columns.map((c) => c.id);

    const moves = await Promise.all(
      [doing, done, todo, doing, done].map((columnId) =>
        w.owner.post(`${tasksUrl()}/${task.id}/move`, { columnId }),
      ),
    );

    expect(statuses(moves).every((s) => s === 200)).toBe(true);
    const after = await allTasks();
    expect(after).toHaveLength(1);
    expect([todo, doing, done]).toContain(after[0]?.columnId);
  });

  it('applies edits to different fields of one task together, none lost', async () => {
    const task = await w.owner.post(tasksUrl(), { title: 'Original' }).then(taskOf);
    const url = `${tasksUrl()}/${task.id}`;

    const edits = await Promise.all([
      w.owner.patch(url, { title: 'New title' }),
      w.owner.patch(url, { priority: 'high' }),
      w.owner.patch(url, { description: 'New text' }),
      w.owner.patch(url, { dueDate: '2030-01-01' }),
    ]);

    expect(statuses(edits)).toEqual([200, 200, 200, 200]);
    const after = await taskOf(await w.owner.get(url));
    expect(after).toMatchObject({
      title: 'New title',
      priority: 'high',
      description: 'New text',
      dueDate: '2030-01-01',
    });
  });

  it('lets two deletes of one task both succeed', async () => {
    const task = await w.owner.post(tasksUrl(), { title: 'Gone' }).then(taskOf);

    const deletes = await Promise.all(
      [1, 2, 3].map(() => w.owner.delete(`${tasksUrl()}/${task.id}`)),
    );

    // The first deletes it; the others find it gone. Either way no server error.
    expect(statuses(deletes).every((s) => s === 204 || s === 404)).toBe(true);
    expect(count(statuses(deletes), 204)).toBeGreaterThanOrEqual(1);
    expect(await allTasks()).toEqual([]);
  });

  it('creates one label when ten people add the same name at once', async () => {
    const names = [
      'Urgent',
      'urgent',
      'URGENT',
      'Urgent',
      'urgent',
      'Urgent',
      'URGENT',
      'urgent',
      'Urgent',
      'urgent',
    ];

    const responses = await Promise.all(
      names.map((name) => w.owner.post('/api/w/acme/labels', { name })),
    );

    expect(count(statuses(responses), 201)).toBe(1);
    expect(count(statuses(responses), 409)).toBe(9);
    const labels = ((await (await w.owner.get('/api/w/acme/labels')).json()) as LabelListResponse)
      .labels;
    expect(labels).toHaveLength(1);
  });

  it('adds a column once when several people add the same name at once', async () => {
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => w.owner.post(`${projectUrl()}/columns`, { name: 'Review' })),
    );

    expect(count(statuses(responses), 201)).toBe(1);
    expect(statuses(responses).filter((s) => s !== 201 && s !== 409)).toEqual([]);
    const columns = ((await (await w.owner.get(projectUrl())).json()) as ProjectResponse).project
      .columns;
    expect(columns.filter((c) => c.name === 'Review')).toHaveLength(1);
  });

  it('never goes past the column limit when many are added at once', async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        w.owner.post(`${projectUrl()}/columns`, { name: `Column ${i}` }),
      ),
    );

    const columns = ((await (await w.owner.get(projectUrl())).json()) as ProjectResponse).project
      .columns;
    expect(columns.length).toBeLessThanOrEqual(MAX_COLUMNS);
    expect(statuses(responses).filter((s) => s !== 201 && s !== 409)).toEqual([]);
    expect(new Set(columns.map((c) => c.name.toLowerCase())).size).toBe(columns.length);
  });

  it('never renames two columns to the same name at once', async () => {
    const [todo, doing] = project.columns;

    const responses = await Promise.all([
      w.owner.patch(`${projectUrl()}/columns/${todo?.id}`, { name: 'Same' }),
      w.owner.patch(`${projectUrl()}/columns/${doing?.id}`, { name: 'same' }),
    ]);

    expect(statuses(responses)).toEqual([200, 409]);
    const names = (
      (await (await w.owner.get(projectUrl())).json()) as ProjectResponse
    ).project.columns.map((c) => c.name.toLowerCase());
    expect(names.filter((n) => n === 'same')).toHaveLength(1);
  });

  it('does not lose a column when two reorders or an add and a reorder collide', async () => {
    const ids = project.columns.map((c) => c.id);

    const responses = await Promise.all([
      w.owner.send('PUT', `${projectUrl()}/columns/order`, { columnIds: [...ids].reverse() }),
      w.owner.post(`${projectUrl()}/columns`, { name: 'Review' }),
      w.owner.send('PUT', `${projectUrl()}/columns/order`, { columnIds: ids }),
    ]);

    expect(statuses(responses).filter((s) => s >= 500)).toEqual([]);
    const after = ((await (await w.owner.get(projectUrl())).json()) as ProjectResponse).project
      .columns;
    for (const id of ids) expect(after.map((c) => c.id)).toContain(id);
    expect(new Set(after.map((c) => c.id)).size).toBe(after.length);
  });

  it('settles on one role when two people change the same member at once', async () => {
    const memberId = w.id('member@example.com');

    const responses = await Promise.all([
      w.owner.patch(`/api/w/acme/members/${memberId}`, { role: 'viewer' }),
      w.owner.patch(`/api/w/acme/members/${memberId}`, { role: 'admin' }),
    ]);

    expect(statuses(responses).filter((s) => s !== 204 && s !== 409)).toEqual([]);
    expect(count(statuses(responses), 204)).toBeGreaterThanOrEqual(1);
    const members = (
      (await (await w.owner.get('/api/w/acme/members')).json()) as {
        members: { userId: string; role: string }[];
      }
    ).members;
    expect(['viewer', 'admin']).toContain(members.find((m) => m.userId === memberId)?.role);
  });

  it('removes a member once and answers the rest clearly', async () => {
    const memberId = w.id('viewer@example.com');

    const responses = await Promise.all(
      [1, 2, 3].map(() => w.owner.delete(`/api/w/acme/members/${memberId}`)),
    );

    expect(statuses(responses).filter((s) => s >= 500)).toEqual([]);
    expect(count(statuses(responses), 204)).toBeGreaterThanOrEqual(1);
    const members = (
      (await (await w.owner.get('/api/w/acme/members')).json()) as { members: { userId: string }[] }
    ).members;
    expect(members.some((m) => m.userId === memberId)).toBe(false);
  });

  it('lets many people comment on one task at the same time, none lost', async () => {
    const task = await w.owner.post(tasksUrl(), { title: 'Busy' }).then(taskOf);
    const url = `${tasksUrl()}/${task.id}/comments`;
    const authors = [w.owner, w.people.admin, w.people.member];

    const responses = await Promise.all(
      Array.from(
        { length: 18 },
        (_, i) => authors[i % 3]?.post(url, { body: `Comment ${i}` }) as Promise<Response>,
      ),
    );

    expect(statuses(responses)).toEqual(Array(18).fill(201));
    const list = (await (await w.owner.get(`${url}?limit=200`)).json()) as {
      comments: { body: string }[];
      total: number;
    };
    expect(list.total).toBe(18);
    expect(new Set(list.comments.map((c) => c.body)).size).toBe(18);
  });

  it('stays correct when a task is deleted while it is being edited and commented on', async () => {
    const task = await w.owner.post(tasksUrl(), { title: 'Doomed' }).then(taskOf);
    const url = `${tasksUrl()}/${task.id}`;

    const responses = await Promise.all([
      w.owner.delete(url),
      w.owner.patch(url, { title: 'Edited' }),
      w.owner.post(`${url}/comments`, { body: 'Late' }),
      w.owner.post(`${url}/move`, { columnId: project.columns[1]?.id }),
    ]);

    expect(statuses(responses).filter((s) => s >= 500)).toEqual([]);
    expect((await w.owner.get(url)).status).toBe(404);
    expect((await allTasks()) as Task[]).toEqual([]);
  });
});
