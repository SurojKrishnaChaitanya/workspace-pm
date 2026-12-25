import {
  MAX_COMMENTS_PER_TASK,
  MAX_PROJECTS_PER_WORKSPACE,
  MAX_TASKS_PER_PROJECT,
} from '@app/shared';
import type { ApiErrorBody, ProjectResponse, TaskResponse } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWithTenant } from '../tenancy/context.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

describe('limits', () => {
  let w: WorkspaceFixture;
  const inWorkspace = <T>(fn: () => Promise<T>) =>
    runWithTenant(
      { tenantId: w.workspaceId, userId: w.id('owner@example.com'), role: 'owner' },
      fn,
    );
  const messageOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error.message;

  beforeEach(async () => {
    w = await setupWorkspace();
  });
  afterEach(async () => {
    await w.close();
  });

  async function project(key = 'WEB') {
    const res = await w.owner.post('/api/w/acme/projects', { name: key, key });
    return ((await res.json()) as ProjectResponse).project;
  }

  describe('projects', () => {
    it('stops at the limit, counting archived projects too', async () => {
      const owner = w.id('owner@example.com');
      await inWorkspace(async () => {
        for (let i = 0; i < MAX_PROJECTS_PER_WORKSPACE; i++) {
          const created = await w.auth.projectStore.create({
            key: `P${i}`,
            name: `Project ${i}`,
            description: '',
            columns: ['To do'],
            createdBy: owner,
          });
          if (i % 2 === 0) await w.auth.projectStore.setArchived(created.id, new Date());
        }
      });

      const res = await w.owner.post('/api/w/acme/projects', { name: 'One more', key: 'MORE' });

      expect(res.status).toBe(409);
      expect(await messageOf(res)).toMatch(/at most 50 projects/);
    });

    it('is counted per workspace: another workspace is not affected', async () => {
      const stranger = await w.userWith('stranger@example.com');
      await stranger.post('/api/workspaces', { name: 'Elsewhere' });
      await inWorkspace(async () => {
        for (let i = 0; i < MAX_PROJECTS_PER_WORKSPACE; i++) {
          await w.auth.projectStore.create({
            key: `P${i}`,
            name: `P${i}`,
            description: '',
            columns: ['To do'],
            createdBy: w.id('owner@example.com'),
          });
        }
      });

      const res = await stranger.post('/api/w/elsewhere/projects', { name: 'Fine', key: 'FINE' });

      expect(res.status).toBe(201);
    });
  });

  describe('tasks', () => {
    it('stops at the limit, and takes one more once a task is deleted', async () => {
      const web = await project();
      const todo = web.columns[0]?.id ?? '';
      await inWorkspace(async () => {
        for (let i = 1; i <= MAX_TASKS_PER_PROJECT; i++) {
          await w.auth.taskStore.create({
            projectId: web.id,
            number: i,
            columnId: todo,
            position: i * 1000,
            title: `T${i}`,
            description: '',
            assigneeId: null,
            priority: 'none',
            dueDate: null,
            labelIds: [],
            createdBy: w.id('owner@example.com'),
          });
        }
      });
      const url = `/api/w/acme/projects/${web.id}/tasks`;

      const refused = await w.owner.post(url, { title: 'One too many' });
      expect(refused.status).toBe(409);
      expect(await messageOf(refused)).toMatch(/at most 5000 tasks/);

      expect((await w.owner.delete(`${url}/${await firstTaskId(url)}`)).status).toBe(204);
      expect((await w.owner.post(url, { title: 'Room again' })).status).toBe(201);
    }, 60_000);

    async function firstTaskId(url: string) {
      const page = (await (await w.owner.get(`${url}?limit=1`)).json()) as {
        tasks: { id: string }[];
      };
      return page.tasks[0]?.id ?? '';
    }

    it('counts each project on its own', async () => {
      const full = await project('FULL');
      const empty = await project('EMPTY');
      await inWorkspace(async () => {
        for (let i = 1; i <= MAX_TASKS_PER_PROJECT; i++) {
          await w.auth.taskStore.create({
            projectId: full.id,
            number: i,
            columnId: full.columns[0]?.id ?? '',
            position: i * 1000,
            title: `T${i}`,
            description: '',
            assigneeId: null,
            priority: 'none',
            dueDate: null,
            labelIds: [],
            createdBy: w.id('owner@example.com'),
          });
        }
      });

      const res = await w.owner.post(`/api/w/acme/projects/${empty.id}/tasks`, { title: 'Fine' });

      expect(res.status).toBe(201);
    }, 60_000);
  });

  describe('comments', () => {
    it('stops at the limit, and takes one more once a comment is deleted', async () => {
      const web = await project();
      const task = (
        (await (
          await w.owner.post(`/api/w/acme/projects/${web.id}/tasks`, { title: 'T' })
        ).json()) as TaskResponse
      ).task;
      await inWorkspace(async () => {
        for (let i = 0; i < MAX_COMMENTS_PER_TASK; i++) {
          await w.auth.commentStore.create({
            taskId: task.id,
            authorId: w.id('owner@example.com'),
            body: `c${i}`,
          });
        }
      });
      const url = `/api/w/acme/projects/${web.id}/tasks/${task.id}/comments`;

      const refused = await w.owner.post(url, { body: 'One too many' });
      expect(refused.status).toBe(409);
      expect(await messageOf(refused)).toMatch(/at most 500 comments/);

      const first = (
        (await (await w.owner.get(`${url}?limit=1`)).json()) as { comments: { id: string }[] }
      ).comments[0];
      expect((await w.owner.delete(`${url}/${first?.id}`)).status).toBe(204);
      expect((await w.owner.post(url, { body: 'Room again' })).status).toBe(201);
    });
  });

  describe('request size', () => {
    it('refuses a huge request body before reading it all', async () => {
      const web = await project();

      const res = await w.owner.post(`/api/w/acme/projects/${web.id}/tasks`, {
        title: 'Big',
        description: 'x'.repeat(300_000),
      });

      expect(res.status).toBe(413);
    });
  });
});
