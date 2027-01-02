import type { Project } from '@app/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryBus } from './bus.js';
import { SseStream } from '../test/sse.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';
import type { TestAuthOptions } from '../test/auth-helpers.js';

const EVENTS = '/api/w/acme/events';

describe('live updates', () => {
  let w: WorkspaceFixture;
  const open: SseStream[] = [];

  async function start(options: TestAuthOptions = {}) {
    w = await setupWorkspace(options);
    return w;
  }
  const watch = async (client: { cookie(name: string): string | undefined }, path = EVENTS) => {
    const stream = await SseStream.open(w.server.url, client as never, path);
    open.push(stream);
    return stream;
  };
  /** Opens a stream and swallows its first two messages ("ready") */
  const watching = async (client: Parameters<typeof watch>[0], path = EVENTS) => {
    const stream = await watch(client, path);
    expect(stream.status).toBe(200);
    expect(await stream.expectNext('ready')).toEqual({});
    return stream;
  };

  afterEach(async () => {
    open.splice(0).forEach((s) => s.close());
    await w.close();
  });

  describe('the connection', () => {
    it('opens as an event stream, tells the page it is live, and asks for quick retries', async () => {
      await start();
      const stream = await watch(w.owner);
      expect(stream.status).toBe(200);
      expect(stream.headers.get('content-type')).toMatch(/^text\/event-stream/);
      expect(stream.headers.get('cache-control')).toContain('no-cache');
      expect(stream.headers.get('x-accel-buffering')).toBe('no');
      expect(await stream.expectNext('ready')).toEqual({});
      expect(stream.retry).toEqual([3000]);
    });

    it('is open to every role of the workspace', async () => {
      await start();
      for (const client of [w.owner, w.people.admin, w.people.member, w.people.viewer]) {
        await watching(client);
      }
    });

    it('needs a login (401), and a stranger gets the same 404 as for a workspace that is not there', async () => {
      await start();
      const anonymous = await fetch(`${w.server.url}${EVENTS}`);
      expect(anonymous.status).toBe(401);

      const stranger = await w.userWith('stranger@example.com');
      const real = await watch(stranger);
      const fake = await watch(stranger, '/api/w/no-such-workspace/events');
      expect(real.status).toBe(404);
      expect(fake.status).toBe(404);
    });

    it('sends a ping now and then, so nothing in between closes the connection and the page can tell it is alive', async () => {
      await start({ streamOptions: { heartbeatMs: 30 } });
      const stream = await watching(w.owner);
      expect(await stream.expectNext('ping')).toEqual({});
      expect(await stream.expectNext('ping')).toEqual({});
    });

    it('cannot be used to change anything', async () => {
      await start();
      for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
        const res = await w.owner.send(method, EVENTS, {});
        expect(res.status, method).toBe(404);
      }
    });
  });

  describe('what is announced', () => {
    it('a change by one person reaches everyone else watching, as ids only', async () => {
      await start();
      const owner = await watching(w.owner);
      const viewer = await watching(w.people.viewer);

      const res = await w.people.member.post('/api/w/acme/labels', { name: 'Secret plan' });
      expect(res.status).toBe(201);

      for (const stream of [owner, viewer]) {
        const data = await stream.expectNext('changed');
        expect(data).toEqual({ resource: 'labels' });
      }
    });

    it('tasks and comments carry the project and task, and never the content', async () => {
      await start();
      const project = (
        (await (
          await w.owner.post('/api/w/acme/projects', { key: 'WEB', name: 'Website' })
        ).json()) as {
          project: Project;
        }
      ).project;
      const viewer = await watching(w.people.viewer);

      const created = await w.owner.post(`/api/w/acme/projects/${project.id}/tasks`, {
        title: 'Confidential merger',
        columnId: project.columns[0]?.id,
      });
      const task = ((await created.json()) as { task: { id: string } }).task;
      expect(await viewer.expectNext('changed')).toEqual({
        resource: 'tasks',
        projectId: project.id,
      });

      await w.owner.post(`/api/w/acme/projects/${project.id}/tasks/${task.id}/comments`, {
        body: 'Do not tell anyone',
      });
      expect(await viewer.expectNext('changed')).toEqual({
        resource: 'comments',
        projectId: project.id,
        taskId: task.id,
      });

      await w.owner.patch(`/api/w/acme/projects/${project.id}/tasks/${task.id}`, {
        title: 'Renamed',
      });
      expect(await viewer.expectNext('changed')).toEqual({
        resource: 'tasks',
        projectId: project.id,
        taskId: task.id,
      });
    });

    it('says nothing about requests that were refused or failed', async () => {
      await start();
      const owner = await watching(w.owner);
      expect((await w.people.viewer.post('/api/w/acme/labels', { name: 'No' })).status).toBe(403);
      expect((await w.owner.post('/api/w/acme/labels', { name: '' })).status).toBe(400);
      expect((await w.owner.delete('/api/w/acme/labels/000000000000000000000000')).status).toBe(
        404,
      );
      expect((await w.owner.get('/api/w/acme/labels')).status).toBe(200);
      expect(await owner.quietFor()).toBe(true);
    });

    it('announces a new member joining through an invitation', async () => {
      await start();
      const owner = await watching(w.owner);
      await w.join('newcomer@example.com', 'member');
      // The invitation, then the person joining
      const kinds: unknown[] = [];
      for (let i = 0; i < 2; i += 1) kinds.push(await owner.expectNext('changed'));
      expect(kinds).toEqual([{ resource: 'invitations' }, { resource: 'members' }]);
    });

    it('a role change is announced and does not close anyone’s stream', async () => {
      await start();
      const viewer = await watching(w.people.viewer);
      const id = w.id('viewer@example.com');
      await w.owner.patch(`/api/w/acme/members/${id}`, { role: 'member' });
      expect(await viewer.expectNext('changed')).toEqual({ resource: 'members', userId: id });
      expect(viewer.isEnded).toBe(false);
    });
  });

  describe('workspaces stay apart', () => {
    it("one workspace's changes never reach another workspace's watchers, in either direction", async () => {
      await start();
      const other = await w.userWith('other@example.com');
      await other.post('/api/workspaces', { name: 'Elsewhere' });

      const inAcme = await watching(w.owner);
      const inElsewhere = await watching(other, '/api/w/elsewhere/events');

      await w.owner.post('/api/w/acme/labels', { name: 'Mine' });
      expect(await inAcme.expectNext('changed')).toEqual({ resource: 'labels' });
      expect(await inElsewhere.quietFor()).toBe(true);

      await other.post('/api/w/elsewhere/labels', { name: 'Theirs' });
      expect(await inElsewhere.expectNext('changed')).toEqual({ resource: 'labels' });
      expect(await inAcme.quietFor()).toBe(true);
    });
  });

  describe('cutting people off', () => {
    it('a removed member’s stream ends at once, and they cannot reconnect', async () => {
      await start();
      const member = await watching(w.people.member);
      const owner = await watching(w.owner);
      const id = w.id('member@example.com');

      await w.owner.delete(`/api/w/acme/members/${id}`);

      expect(await member.expectNext('bye')).toEqual({ reason: 'removed' });
      await member.ended;
      expect(member.isEnded).toBe(true);
      // Others are told who left; the removed person's stream got "bye" instead of the news
      expect(await owner.expectNext('changed')).toEqual({
        resource: 'members',
        userId: id,
        removed: true,
      });

      expect((await watch(w.people.member)).status).toBe(404);
    });

    it('someone who leaves is cut off the same way', async () => {
      await start();
      const viewer = await watching(w.people.viewer);
      await w.people.viewer.delete(`/api/w/acme/members/${w.id('viewer@example.com')}`);
      expect(await viewer.expectNext('bye')).toEqual({ reason: 'removed' });
    });

    it('only the removed person’s streams end, in every one of their tabs', async () => {
      await start();
      const tab1 = await watching(w.people.member);
      const tab2 = await watching(w.people.member);
      const admin = await watching(w.people.admin);

      await w.owner.delete(`/api/w/acme/members/${w.id('member@example.com')}`);

      expect(await tab1.expectNext('bye')).toEqual({ reason: 'removed' });
      expect(await tab2.expectNext('bye')).toEqual({ reason: 'removed' });
      expect((await admin.expectNext('changed')) as object).toMatchObject({ removed: true });
      expect(admin.isEnded).toBe(false);
    });

    it('catches a removal nobody announced (Redis down, say) at the next check', async () => {
      await start({ streamOptions: { recheckMs: 40 } });
      const member = await watching(w.people.member);

      // Removed through the service, not the HTTP route: nothing is published
      await w.auth.workspaces.removeMember(
        {
          userId: w.id('owner@example.com'),
          role: 'owner',
          workspace: { id: w.workspaceId, name: 'Acme' },
        },
        w.id('member@example.com'),
      );

      expect(await member.expectNext('bye')).toEqual({ reason: 'no longer allowed' });
    });

    it('ends when the login token expires, so the browser has to renew it', async () => {
      let now = Date.now();
      await start({ now: () => new Date(now), streamOptions: { recheckMs: 40 } });
      const stream = await watching(w.owner);

      now += 20 * 60 * 1000; // past the 15-minute access token
      expect(await stream.expectNext('bye')).toEqual({ reason: 'no longer allowed' });
    });

    it('keeps the stream open when the check itself fails for another reason', async () => {
      await start({ streamOptions: { recheckMs: 40 } });
      const stream = await watching(w.owner);
      const original = w.auth.workspaces.resolve;
      w.auth.workspaces.resolve = () => Promise.reject(new Error('database hiccup'));
      // Several checks happen in this time; none may close the stream (no "bye")
      expect(await stream.next(250)).toBeNull();
      w.auth.workspaces.resolve = original;
      expect(stream.isEnded).toBe(false);
    });
  });

  describe('limits', () => {
    it('lets one person keep a few tabs open, and closes the oldest beyond that', async () => {
      await start({ streamOptions: { maxPerUser: 2 } });
      const first = await watching(w.owner);
      const second = await watching(w.owner);
      const third = await watching(w.owner);

      expect(await first.expectNext('bye')).toEqual({ reason: 'too many connections' });
      expect(second.isEnded).toBe(false);
      expect(third.isEnded).toBe(false);
      expect(w.auth.realtime.openStreams()).toBe(2);
    });

    it('refuses new connections when the server is full (429)', async () => {
      await start({ streamOptions: { maxTotal: 1 } });
      await watching(w.owner);
      const refused = await watch(w.people.admin);
      expect(refused.status).toBe(429);
    });

    it('counts a connection as closed when the browser goes away', async () => {
      await start();
      const stream = await watching(w.owner);
      expect(w.auth.realtime.openStreams()).toBe(1);
      stream.close();
      await stream.ended;
      for (let i = 0; i < 20 && w.auth.realtime.openStreams() > 0; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(w.auth.realtime.openStreams()).toBe(0);
    });

    it('ends every stream on shutdown', async () => {
      await start();
      const a = await watching(w.owner);
      const b = await watching(w.people.viewer);
      w.auth.realtime.closeStreams();
      expect(await a.expectNext('bye')).toEqual({ reason: 'shutdown' });
      expect(await b.expectNext('bye')).toEqual({ reason: 'shutdown' });
      expect(w.auth.realtime.openStreams()).toBe(0);
    });
  });

  describe('several servers', () => {
    it('a change made through another server, over a shared bus, reaches this server’s browsers', async () => {
      const bus = createMemoryBus();
      await start({ realtimeBus: bus });
      const owner = await watching(w.owner);

      // What another server would do: publish on the shared bus
      bus.publish(w.workspaceId, { resource: 'tasks', projectId: 'p-elsewhere' });

      expect(await owner.expectNext('changed')).toEqual({
        resource: 'tasks',
        projectId: 'p-elsewhere',
      });
    });
  });
});
