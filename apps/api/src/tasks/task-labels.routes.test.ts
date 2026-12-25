import type {
  Label,
  LabelResponse,
  ProjectResponse,
  Task,
  TaskListResponse,
  TaskResponse,
} from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

describe('labels on tasks', () => {
  let w: WorkspaceFixture;
  let tasksUrl: string;
  let tasksUrl2: string;
  let bug: Label;
  let ui: Label;

  beforeEach(async () => {
    w = await setupWorkspace();
    const project = async (key: string) =>
      (
        (await (
          await w.owner.post('/api/w/acme/projects', { name: key, key })
        ).json()) as ProjectResponse
      ).project;
    tasksUrl = `/api/w/acme/projects/${(await project('WEB')).id}/tasks`;
    tasksUrl2 = `/api/w/acme/projects/${(await project('API')).id}/tasks`;
    bug = await addLabel('Bug');
    ui = await addLabel('UI');
  });
  afterEach(async () => {
    await w.close();
  });

  async function addLabel(name: string, slug = 'acme', as = w.owner) {
    const res = await as.post(`/api/w/${slug}/labels`, { name });
    expect(res.status).toBe(201);
    return ((await res.json()) as LabelResponse).label;
  }
  const taskOf = async (res: Response) => ((await res.json()) as TaskResponse).task;
  async function add(title: string, extra: Record<string, unknown> = {}, url = tasksUrl) {
    const res = await w.owner.post(url, { title, ...extra });
    expect(res.status, `creating ${title}`).toBe(201);
    return taskOf(res);
  }
  const reload = async (task: Task, url = tasksUrl) =>
    taskOf(await w.owner.get(`${url}/${task.id}`));
  const titles = async (query: string) =>
    ((await (await w.owner.get(`${tasksUrl}${query}`)).json()) as TaskListResponse).tasks.map(
      (t) => t.title,
    );

  it('creates a task with labels, and none by default', async () => {
    const plain = await add('Plain');
    const labelled = await add('Labelled', { labelIds: [bug.id, ui.id] });

    expect(plain.labelIds).toEqual([]);
    expect(labelled.labelIds).toEqual([bug.id, ui.id]);
    expect((await reload(labelled)).labelIds).toEqual([bug.id, ui.id]);
  });

  it('counts a label given twice once', async () => {
    const task = await add('Twice', { labelIds: [bug.id, bug.id] });
    expect(task.labelIds).toEqual([bug.id]);
  });

  it('replaces the whole list on edit, and an empty list clears it', async () => {
    const task = await add('T', { labelIds: [bug.id] });

    const swapped = await taskOf(
      await w.owner.patch(`${tasksUrl}/${task.id}`, { labelIds: [ui.id] }),
    );
    expect(swapped.labelIds).toEqual([ui.id]);
    const both = await taskOf(
      await w.owner.patch(`${tasksUrl}/${task.id}`, { labelIds: [bug.id, ui.id] }),
    );
    expect(both.labelIds).toEqual([bug.id, ui.id]);
    const untouched = await taskOf(
      await w.owner.patch(`${tasksUrl}/${task.id}`, { title: 'Renamed' }),
    );
    expect(untouched.labelIds).toEqual([bug.id, ui.id]);
    const cleared = await taskOf(await w.owner.patch(`${tasksUrl}/${task.id}`, { labelIds: [] }));
    expect(cleared.labelIds).toEqual([]);
  });

  it('lets members label tasks, and refuses viewers', async () => {
    const task = await add('T');

    expect(
      (await w.people.member.patch(`${tasksUrl}/${task.id}`, { labelIds: [bug.id] })).status,
    ).toBe(200);
    expect(
      (await w.people.viewer.patch(`${tasksUrl}/${task.id}`, { labelIds: [ui.id] })).status,
    ).toBe(403);
    expect((await reload(task)).labelIds).toEqual([bug.id]);
  });

  it('refuses labels that do not exist, that are malformed, or that belong to another workspace', async () => {
    const stranger = await w.userWith('stranger@example.com');
    await stranger.post('/api/workspaces', { name: 'Elsewhere' });
    const foreign = await addLabel('Foreign', 'elsewhere', stranger);
    const task = await add('T');

    for (const labelIds of [
      ['64b7f0c2a1b2c3d4e5f60718'],
      ['not-an-id'],
      [foreign.id],
      [bug.id, foreign.id],
    ]) {
      expect((await w.owner.post(tasksUrl, { title: 'X', labelIds })).status).toBe(400);
      expect((await w.owner.patch(`${tasksUrl}/${task.id}`, { labelIds })).status).toBe(400);
    }
    expect((await reload(task)).labelIds).toEqual([]);
  });

  it('refuses more than ten labels on one task', async () => {
    const many: string[] = [];
    for (let i = 0; i < 11; i++) many.push((await addLabel(`L${i}`)).id);

    expect((await w.owner.post(tasksUrl, { title: 'X', labelIds: many })).status).toBe(400);
    expect((await w.owner.post(tasksUrl, { title: 'X', labelIds: many.slice(0, 10) })).status).toBe(
      201,
    );
  });

  it('filters the list by label', async () => {
    await add('A', { labelIds: [bug.id] });
    await add('B', { labelIds: [bug.id, ui.id] });
    await add('C', { labelIds: [ui.id] });
    await add('D');

    expect(await titles(`?labelId=${bug.id}`)).toEqual(['A', 'B']);
    expect(await titles(`?labelId=${ui.id}`)).toEqual(['B', 'C']);
    expect(await titles('?labelId=64b7f0c2a1b2c3d4e5f60718')).toEqual([]);
    expect(await titles(`?labelId=${bug.id}&limit=1`)).toEqual(['A']);
  });

  it('removes a deleted label from every task in every project of the workspace', async () => {
    const one = await add('One', { labelIds: [bug.id, ui.id] });
    const other = await add('Other project', { labelIds: [bug.id] }, tasksUrl2);
    const untouched = await add('Untouched', { labelIds: [ui.id] });

    expect((await w.owner.delete(`/api/w/acme/labels/${bug.id}`)).status).toBe(204);

    expect((await reload(one)).labelIds).toEqual([ui.id]);
    expect((await reload(other, tasksUrl2)).labelIds).toEqual([]);
    expect((await reload(untouched)).labelIds).toEqual([ui.id]);
    expect(await titles(`?labelId=${bug.id}`)).toEqual([]);
    // ...and the name is free again, with no tasks attached to the new label
    const again = await addLabel('Bug');
    expect(await titles(`?labelId=${again.id}`)).toEqual([]);
  });

  it('does not touch another workspace’s tasks when a label is deleted', async () => {
    const stranger = await w.userWith('stranger@example.com');
    await stranger.post('/api/workspaces', { name: 'Elsewhere' });
    const project = (
      (await (
        await stranger.post('/api/w/elsewhere/projects', { name: 'Theirs', key: 'THR' })
      ).json()) as ProjectResponse
    ).project;
    const theirLabel = await addLabel('Bug', 'elsewhere', stranger);
    const theirTask = taskOf(
      await stranger.post(`/api/w/elsewhere/projects/${project.id}/tasks`, {
        title: 'Theirs',
        labelIds: [theirLabel.id],
      }),
    );

    await w.owner.delete(`/api/w/acme/labels/${bug.id}`);

    const after = await stranger.get(
      `/api/w/elsewhere/projects/${project.id}/tasks/${(await theirTask).id}`,
    );
    expect((await taskOf(after)).labelIds).toEqual([theirLabel.id]);
  });
});
