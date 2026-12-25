import type {
  ApiErrorBody,
  Label,
  LabelResponse,
  Project,
  ProjectResponse,
  Task,
  TaskResponse,
} from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TestClient } from '../test/auth-helpers.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

/**
 * Ids from one workspace used in another. The person here belongs to BOTH workspaces, so they
 * are signed in and allowed in each: the only thing that can stop them is that the ids of the
 * other workspace mean nothing here. That is the mistake (or attack) these tests are about.
 */
describe('ids from another workspace', () => {
  let w: WorkspaceFixture;
  let traveller: TestClient; // member of acme, owner of travel
  let acmeProject: Project;
  let acmeTask: Task;
  let acmeLabel: Label;
  let acmeCommentId: string;
  let travelProject: Project;
  let travelTask: Task;
  let travelLabel: Label;
  let travelCommentId: string;

  const json = async <T>(res: Response) => (await res.json()) as T;
  const created = async <T>(res: Response, what: string): Promise<T> => {
    expect(res.status, what).toBeLessThan(300);
    return json<T>(res);
  };

  async function seed(client: TestClient, slug: string, key: string) {
    const project = (
      await created<ProjectResponse>(
        await client.post(`/api/w/${slug}/projects`, { name: key, key }),
        'project',
      )
    ).project;
    const task = (
      await created<TaskResponse>(
        await client.post(`/api/w/${slug}/projects/${project.id}/tasks`, { title: `${key} task` }),
        'task',
      )
    ).task;
    const label = (
      await created<LabelResponse>(
        await client.post(`/api/w/${slug}/labels`, { name: `${key} label` }),
        'label',
      )
    ).label;
    const comment = await created<{ comment: { id: string } }>(
      await client.post(`/api/w/${slug}/projects/${project.id}/tasks/${task.id}/comments`, {
        body: 'hi',
      }),
      'comment',
    );
    return { project, task, label, commentId: comment.comment.id };
  }

  beforeEach(async () => {
    w = await setupWorkspace();
    traveller = await w.join('traveller@example.com', 'member');
    await traveller.post('/api/workspaces', { name: 'Travel' });
    ({
      project: acmeProject,
      task: acmeTask,
      label: acmeLabel,
      commentId: acmeCommentId,
    } = await seed(w.owner, 'acme', 'ACM'));
    ({
      project: travelProject,
      task: travelTask,
      label: travelLabel,
      commentId: travelCommentId,
    } = await seed(traveller, 'travel', 'TRV'));
  });
  afterEach(async () => {
    await w.close();
  });

  /** Every request that takes ids, written with the ids of ONE workspace. */
  function requestsWith(
    slug: string,
    ids: { project: Project; task: Task; label: Label; commentId: string },
  ) {
    const p = `/api/w/${slug}/projects/${ids.project.id}`;
    const t = `${p}/tasks/${ids.task.id}`;
    const column = ids.project.columns[0]?.id ?? '';
    return [
      ['GET', p],
      ['PATCH', p, { name: 'X' }],
      ['POST', `${p}/archive`],
      ['POST', `${p}/restore`],
      ['POST', `${p}/columns`, { name: 'X' }],
      ['PATCH', `${p}/columns/${column}`, { name: 'X' }],
      ['DELETE', `${p}/columns/${column}`],
      ['GET', `${p}/tasks`],
      ['POST', `${p}/tasks`, { title: 'X' }],
      ['GET', t],
      ['PATCH', t, { title: 'X' }],
      ['DELETE', t],
      ['POST', `${t}/move`, { columnId: column }],
      ['GET', `${t}/comments`],
      ['POST', `${t}/comments`, { body: 'X' }],
      ['PATCH', `${t}/comments/${ids.commentId}`, { body: 'X' }],
      ['DELETE', `${t}/comments/${ids.commentId}`],
      ['PATCH', `/api/w/${slug}/labels/${ids.label.id}`, { name: 'X' }],
      ['DELETE', `/api/w/${slug}/labels/${ids.label.id}`],
    ] as const;
  }

  async function send(
    client: TestClient,
    [method, path, body]: readonly [string, string, unknown?],
  ) {
    const call = { GET: 'get', POST: 'post', PATCH: 'patch', DELETE: 'delete', PUT: 'put' }[
      method
    ] as 'get';
    return (client[call] as (path: string, body?: unknown) => Promise<Response>)(path, body);
  }

  it("answers 404 to every request that uses acme's ids inside the other workspace", async () => {
    const attempts = requestsWith('travel', {
      project: acmeProject,
      task: acmeTask,
      label: acmeLabel,
      commentId: acmeCommentId,
    });
    for (const attempt of attempts) {
      const res = await send(traveller, attempt);
      expect(res.status, `${attempt[0]} ${attempt[1]}`).toBe(404);
    }
  });

  it("answers 404 to every request that uses the other workspace's ids inside acme", async () => {
    const attempts = requestsWith('acme', {
      project: travelProject,
      task: travelTask,
      label: travelLabel,
      commentId: travelCommentId,
    });
    for (const attempt of attempts) {
      const res = await send(w.owner, attempt);
      expect(res.status, `${attempt[0]} ${attempt[1]}`).toBe(404);
    }
  });

  it('left everything in both workspaces exactly as it was', async () => {
    for (const attempt of requestsWith('travel', {
      project: acmeProject,
      task: acmeTask,
      label: acmeLabel,
      commentId: acmeCommentId,
    })) {
      await send(traveller, attempt);
    }
    for (const attempt of requestsWith('acme', {
      project: travelProject,
      task: travelTask,
      label: travelLabel,
      commentId: travelCommentId,
    })) {
      await send(w.owner, attempt);
    }

    const acme = await json<TaskResponse>(
      await w.owner.get(`/api/w/acme/projects/${acmeProject.id}/tasks/${acmeTask.id}`),
    );
    const travel = await json<TaskResponse>(
      await traveller.get(`/api/w/travel/projects/${travelProject.id}/tasks/${travelTask.id}`),
    );
    expect(acme.task).toEqual(acmeTask);
    expect(travel.task).toEqual(travelTask);
    expect(
      (await json<{ labels: Label[] }>(await w.owner.get('/api/w/acme/labels'))).labels,
    ).toEqual([acmeLabel]);
    expect(
      (await json<{ labels: Label[] }>(await traveller.get('/api/w/travel/labels'))).labels,
    ).toEqual([travelLabel]);
  });

  it('refuses an assignee who belongs to the other workspace only', async () => {
    await w.join('loner@example.com', 'member', 'travel', traveller); // in travel, never in acme
    const lonerId = w.id('loner@example.com');
    const url = `/api/w/acme/projects/${acmeProject.id}/tasks`;

    expect((await w.owner.post(url, { title: 'X', assigneeId: lonerId })).status).toBe(400);
    expect((await w.owner.patch(`${url}/${acmeTask.id}`, { assigneeId: lonerId })).status).toBe(
      400,
    );
    expect(
      (await w.owner.get(`${url}/${acmeTask.id}`).then((r) => json<TaskResponse>(r))).task
        .assigneeId,
    ).toBeNull();
  });

  it('refuses labels of the other workspace on create and on edit', async () => {
    const url = `/api/w/acme/projects/${acmeProject.id}/tasks`;

    expect((await w.owner.post(url, { title: 'X', labelIds: [travelLabel.id] })).status).toBe(400);
    expect(
      (await w.owner.patch(`${url}/${acmeTask.id}`, { labelIds: [travelLabel.id] })).status,
    ).toBe(400);
  });

  it('refuses columns of another project, or of another workspace', async () => {
    const other = (
      await created<ProjectResponse>(
        await w.owner.post('/api/w/acme/projects', { name: 'Other', key: 'OTH' }),
        'other',
      )
    ).project;
    const url = `/api/w/acme/projects/${acmeProject.id}/tasks`;
    for (const columnId of [other.columns[0]?.id, travelProject.columns[0]?.id]) {
      expect((await w.owner.post(url, { title: 'X', columnId })).status).toBe(400);
      expect((await w.owner.post(`${url}/${acmeTask.id}/move`, { columnId })).status).toBe(400);
    }
    expect(
      (await json<TaskResponse>(await w.owner.get(`${url}/${acmeTask.id}`))).task.columnId,
    ).toBe(acmeTask.columnId);
  });

  it('refuses neighbours from another project or another workspace when moving', async () => {
    const column = acmeProject.columns[1]?.id ?? '';
    const other = (
      await created<ProjectResponse>(
        await w.owner.post('/api/w/acme/projects', { name: 'Other', key: 'OTH' }),
        'other',
      )
    ).project;
    const otherTask = (
      await created<TaskResponse>(
        await w.owner.post(`/api/w/acme/projects/${other.id}/tasks`, { title: 'O' }),
        'task',
      )
    ).task;
    const url = `/api/w/acme/projects/${acmeProject.id}/tasks/${acmeTask.id}/move`;

    for (const neighbour of [otherTask.id, travelTask.id]) {
      expect(
        (await w.owner.post(url, { columnId: column, afterTaskId: neighbour })).status,
        'after',
      ).toBe(409);
      expect(
        (await w.owner.post(url, { columnId: column, beforeTaskId: neighbour })).status,
        'before',
      ).toBe(409);
    }
    const after = await json<TaskResponse>(
      await w.owner.get(`/api/w/acme/projects/${acmeProject.id}/tasks/${acmeTask.id}`),
    );
    expect(after.task).toEqual(acmeTask);
  });

  it('cuts off a removed member at once, in every route', async () => {
    const url = `/api/w/acme/projects/${acmeProject.id}/tasks/${acmeTask.id}`;
    expect((await traveller.get(url)).status).toBe(200);

    expect(
      (await w.owner.delete(`/api/w/acme/members/${w.id('traveller@example.com')}`)).status,
    ).toBe(204);

    for (const attempt of requestsWith('acme', {
      project: acmeProject,
      task: acmeTask,
      label: acmeLabel,
      commentId: acmeCommentId,
    })) {
      expect((await send(traveller, attempt)).status, `${attempt[0]} ${attempt[1]}`).toBe(404);
    }
    // ...while their own workspace still works
    expect((await traveller.get(`/api/w/travel/projects/${travelProject.id}`)).status).toBe(200);
  });

  it('applies a demotion at once', async () => {
    const url = `/api/w/acme/projects/${acmeProject.id}/tasks`;
    expect((await traveller.post(url, { title: 'Before' })).status).toBe(201);

    await w.owner.patch(`/api/w/acme/members/${w.id('traveller@example.com')}`, { role: 'viewer' });

    expect((await traveller.post(url, { title: 'After' })).status).toBe(403);
    expect((await traveller.get(url)).status).toBe(200);
  });

  it('gives the same error whether a workspace is missing or just not yours', async () => {
    const strangerRes = await traveller.get(`/api/w/acme-does-not-exist/projects`);
    const outsider = await w.userWith('outsider@example.com');
    const notMember = await outsider.get('/api/w/acme/projects');

    expect(strangerRes.status).toBe(404);
    expect(notMember.status).toBe(404);
    expect((await json<ApiErrorBody>(notMember)).error.message).toBe(
      (await json<ApiErrorBody>(strangerRes)).error.message,
    );
  });
});
