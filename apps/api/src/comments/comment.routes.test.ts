import type {
  ApiErrorBody,
  Comment,
  CommentListResponse,
  CommentResponse,
  ProjectResponse,
  TaskResponse,
} from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWithTenant } from '../tenancy/context.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

describe('comments', () => {
  let w: WorkspaceFixture;
  let projectId: string;
  let archivableProjectId: string;
  let taskId: string;
  let otherTaskId: string;
  let archivedTaskId: string;

  beforeEach(async () => {
    w = await setupWorkspace();
    const project = async (key: string) =>
      (
        (await (
          await w.owner.post('/api/w/acme/projects', { name: key, key })
        ).json()) as ProjectResponse
      ).project.id;
    projectId = await project('WEB');
    archivableProjectId = await project('OLD');
    const task = async (project: string, title: string) =>
      (
        (await (
          await w.owner.post(`/api/w/acme/projects/${project}/tasks`, { title })
        ).json()) as TaskResponse
      ).task.id;
    taskId = await task(projectId, 'Task');
    otherTaskId = await task(projectId, 'Other task');
    archivedTaskId = await task(archivableProjectId, 'Archived task');
  });
  afterEach(async () => {
    await w.close();
  });

  const url = (task = taskId, project = projectId, slug = 'acme') =>
    `/api/w/${slug}/projects/${project}/tasks/${task}/comments`;
  const commentOf = async (res: Response) => ((await res.json()) as CommentResponse).comment;
  const errorOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error;
  const page = async (query = '', as = w.owner, task = taskId) =>
    (await (await as.get(`${url(task)}${query}`)).json()) as CommentListResponse;
  async function say(body: string, as = w.owner, task = taskId, project = projectId) {
    const res = await as.post(url(task, project), { body });
    expect(res.status, `commenting ${body}`).toBe(201);
    return commentOf(res);
  }

  describe('writing', () => {
    it('adds a comment with the author and no edit time', async () => {
      const res = await w.people.member.post(url(), { body: '  Looks good  ' });
      const comment = await commentOf(res);

      expect(res.status).toBe(201);
      expect(comment).toMatchObject({
        taskId,
        authorId: w.id('member@example.com'),
        body: 'Looks good', // trimmed
        editedAt: null,
      });
      expect(Object.keys(comment).sort()).toEqual([
        'authorId',
        'body',
        'createdAt',
        'editedAt',
        'id',
        'taskId',
      ]);
    });

    it('lets owners, admins and members comment, and refuses viewers', async () => {
      expect((await w.owner.post(url(), { body: 'o' })).status).toBe(201);
      expect((await w.people.admin.post(url(), { body: 'a' })).status).toBe(201);
      expect((await w.people.member.post(url(), { body: 'm' })).status).toBe(201);
      expect((await w.people.viewer.post(url(), { body: 'v' })).status).toBe(403);
      expect((await page()).total).toBe(3);
    });

    it.each([
      ['no body', {}],
      ['an empty body', { body: '   ' }],
      ['a body that is too long', { body: 'x'.repeat(5001) }],
      ['a body that is not text', { body: 42 }],
    ])('rejects %s', async (_label, payload) => {
      expect((await w.owner.post(url(), payload)).status).toBe(400);
      expect((await page()).total).toBe(0);
    });

    it('ignores anything the client says about the author, task or times', async () => {
      const comment = await commentOf(
        await w.people.member.post(url(), {
          body: 'Sneaky',
          authorId: w.id('owner@example.com'),
          taskId: otherTaskId,
          createdAt: '2000-01-01T00:00:00Z',
          editedAt: '2000-01-01T00:00:00Z',
        }),
      );

      expect(comment.authorId).toBe(w.id('member@example.com'));
      expect(comment.taskId).toBe(taskId);
      expect(comment.editedAt).toBeNull();
      expect(comment.createdAt.startsWith('2000')).toBe(false);
    });

    it('answers 404 for an unknown task or project, and for a task reached through another project', async () => {
      const ghost = '64b7f0c2a1b2c3d4e5f60718';

      expect((await w.owner.post(url(ghost), { body: 'x' })).status).toBe(404);
      expect((await w.owner.post(url(taskId, ghost), { body: 'x' })).status).toBe(404);
      expect((await w.owner.post(url('not-an-id'), { body: 'x' })).status).toBe(404);
      // The task exists, but not in that project
      expect((await w.owner.post(url(taskId, archivableProjectId), { body: 'x' })).status).toBe(
        404,
      );
    });
  });

  describe('reading', () => {
    it('lets every role read the comments, oldest first', async () => {
      await say('first');
      await say('second', w.people.admin);
      await say('third', w.people.member);

      for (const client of [w.owner, ...Object.values(w.people)]) {
        expect((await page('', client)).comments.map((c) => c.body)).toEqual([
          'first',
          'second',
          'third',
        ]);
      }
    });

    it('pages through the comments and reports the total', async () => {
      for (const body of ['1', '2', '3', '4', '5']) await say(body);

      const first = await page('?limit=2');
      const second = await page('?limit=2&offset=2');
      const last = await page('?limit=2&offset=4');

      expect(first.comments.map((c) => c.body)).toEqual(['1', '2']);
      expect(second.comments.map((c) => c.body)).toEqual(['3', '4']);
      expect(last.comments.map((c) => c.body)).toEqual(['5']);
      expect([first.total, second.total, last.total]).toEqual([5, 5, 5]);
      expect((await page('?offset=10')).comments).toEqual([]);
    });

    it.each(['limit=0', 'limit=201', 'limit=abc', 'offset=-1'])(
      'rejects the query %s',
      async (query) => {
        expect((await w.owner.get(`${url()}?${query}`)).status).toBe(400);
      },
    );

    it('keeps each task’s comments to itself', async () => {
      await say('on task one');
      await say('on task two', w.owner, otherTaskId);

      expect((await page()).comments.map((c) => c.body)).toEqual(['on task one']);
      expect((await page('', w.owner, otherTaskId)).comments.map((c) => c.body)).toEqual([
        'on task two',
      ]);
    });

    it('answers 404 for an unknown task', async () => {
      expect((await w.owner.get(url('64b7f0c2a1b2c3d4e5f60718'))).status).toBe(404);
    });
  });

  describe('editing', () => {
    it('lets authors edit their own comment, which stamps the edit time', async () => {
      const comment = await say('Frist', w.people.member);

      const res = await w.people.member.patch(`${url()}/${comment.id}`, { body: 'First' });
      const edited = await commentOf(res);

      expect(res.status).toBe(200);
      expect(edited).toMatchObject({ body: 'First', id: comment.id, authorId: comment.authorId });
      expect(edited.editedAt).not.toBeNull();
      expect(edited.createdAt).toBe(comment.createdAt);
    });

    it('lets owners and admins edit their own comments too', async () => {
      const mine = await say('owner says', w.owner);
      const theirs = await say('admin says', w.people.admin);

      expect((await w.owner.patch(`${url()}/${mine.id}`, { body: 'changed' })).status).toBe(200);
      expect(
        (await w.people.admin.patch(`${url()}/${theirs.id}`, { body: 'changed' })).status,
      ).toBe(200);
    });

    it('never lets anyone edit someone else’s comment, not even the owner', async () => {
      const comment = await say('Original', w.people.member);

      expect((await w.owner.patch(`${url()}/${comment.id}`, { body: 'Rewritten' })).status).toBe(
        403,
      );
      expect(
        (await w.people.admin.patch(`${url()}/${comment.id}`, { body: 'Rewritten' })).status,
      ).toBe(403);
      expect(
        (await w.people.viewer.patch(`${url()}/${comment.id}`, { body: 'Rewritten' })).status,
      ).toBe(403);
      expect((await page()).comments[0]).toMatchObject({ body: 'Original', editedAt: null });
    });

    it('refuses a demoted author, because viewers cannot comment or edit', async () => {
      const comment = await say('Mine', w.people.member);
      await w.owner.patch(`/api/w/acme/members/${w.id('member@example.com')}`, { role: 'viewer' });

      expect(
        (await w.people.member.patch(`${url()}/${comment.id}`, { body: 'Changed' })).status,
      ).toBe(403);
    });

    it('rejects an empty edit, and answers 404 for unknown comments and tasks', async () => {
      const comment = await say('x', w.owner);

      expect((await w.owner.patch(`${url()}/${comment.id}`, { body: ' ' })).status).toBe(400);
      expect((await w.owner.patch(`${url()}/64b7f0c2a1b2c3d4e5f60718`, { body: 'y' })).status).toBe(
        404,
      );
      expect((await w.owner.patch(`${url()}/not-an-id`, { body: 'y' })).status).toBe(404);
      expect((await w.owner.patch(`${url(otherTaskId)}/${comment.id}`, { body: 'y' })).status).toBe(
        404,
      );
    });
  });

  describe('deleting', () => {
    it('lets owners and admins delete any comment', async () => {
      const byMember = await say('m', w.people.member);
      const byAdmin = await say('a', w.people.admin);

      expect((await w.owner.delete(`${url()}/${byMember.id}`)).status).toBe(204);
      expect((await w.people.admin.delete(`${url()}/${byAdmin.id}`)).status).toBe(204);
      expect((await page()).total).toBe(0);
    });

    it('lets a member delete only their own comments', async () => {
      const mine = await say('mine', w.people.member);
      const theirs = await say('theirs', w.people.admin);

      expect((await w.people.member.delete(`${url()}/${theirs.id}`)).status).toBe(403);
      expect((await w.people.member.delete(`${url()}/${mine.id}`)).status).toBe(204);
      expect((await page()).comments.map((c) => c.body)).toEqual(['theirs']);
    });

    it('never lets a viewer delete, even a comment from before they were demoted', async () => {
      const comment = await say('old', w.people.member);
      await w.owner.patch(`/api/w/acme/members/${w.id('member@example.com')}`, { role: 'viewer' });

      expect((await w.people.member.delete(`${url()}/${comment.id}`)).status).toBe(403);
      expect((await w.people.viewer.delete(`${url()}/${comment.id}`)).status).toBe(403);
      expect((await page()).total).toBe(1);
    });

    it('answers 404 once it is gone, and for unknown ids', async () => {
      const comment = await say('x');

      expect((await w.owner.delete(`${url()}/${comment.id}`)).status).toBe(204);
      expect((await w.owner.delete(`${url()}/${comment.id}`)).status).toBe(404);
      expect((await w.owner.delete(`${url()}/not-an-id`)).status).toBe(404);
    });

    it('goes away with its task', async () => {
      await say('one');
      await say('two');
      await say('keep', w.owner, otherTaskId);
      const store = w.auth.commentStore;
      const count = (task: string) =>
        runWithTenant(
          { tenantId: w.workspaceId, userId: w.id('owner@example.com'), role: 'owner' },
          () => store.count(task),
        );
      expect(await count(taskId)).toBe(2);

      expect(
        (await w.owner.delete(`/api/w/acme/projects/${projectId}/tasks/${taskId}`)).status,
      ).toBe(204);

      expect(await count(taskId)).toBe(0);
      expect(await count(otherTaskId)).toBe(1);
    });
  });

  describe('archived projects and other workspaces', () => {
    it('keeps comments readable but read-only in an archived project', async () => {
      const comment = await say('before', w.owner, archivedTaskId, archivableProjectId);
      await w.owner.post(`/api/w/acme/projects/${archivableProjectId}/archive`);
      const base = url(archivedTaskId, archivableProjectId);

      expect((await w.owner.get(base)).status).toBe(200);
      for (const res of [
        await w.owner.post(base, { body: 'after' }),
        await w.owner.patch(`${base}/${comment.id}`, { body: 'edited' }),
        await w.owner.delete(`${base}/${comment.id}`),
      ]) {
        expect(res.status).toBe(409);
        expect((await errorOf(res)).message).toMatch(/archived/i);
      }
      expect(
        ((await (await w.owner.get(base)).json()) as CommentListResponse).comments[0]?.body,
      ).toBe('before');
    });

    it('never lets another workspace see or touch comments, whatever the route', async () => {
      const comment: Comment = await say('Secret');
      const stranger = await w.userWith('stranger@example.com');
      await stranger.post('/api/workspaces', { name: 'Elsewhere' });
      const theirs = url(taskId, projectId, 'elsewhere'); // OUR ids, THEIR workspace

      const attempts = [
        stranger.get(theirs),
        stranger.post(theirs, { body: 'Injected' }),
        stranger.patch(`${theirs}/${comment.id}`, { body: 'Hijacked' }),
        stranger.delete(`${theirs}/${comment.id}`),
      ];
      for (const res of await Promise.all(attempts)) expect(res.status).toBe(404);

      expect((await page()).comments).toEqual([comment]);
    });

    it('answers 404 (not 403) to someone outside the workspace', async () => {
      const outsider = await w.userWith('outsider@example.com');
      expect((await outsider.get(url())).status).toBe(404);
    });
  });
});
