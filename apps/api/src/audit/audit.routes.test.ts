import type { ApiErrorBody, AuditEvent, AuditListResponse, Project } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

describe('audit log', () => {
  let w: WorkspaceFixture;

  beforeEach(async () => {
    w = await setupWorkspace();
  });
  afterEach(async () => {
    await w.close();
  });

  const url = (query = '', slug = 'acme') => `/api/w/${slug}/audit${query}`;
  const page = async (query = '', as = w.owner, slug = 'acme') =>
    (await (await as.get(url(query, slug))).json()) as AuditListResponse;
  const events = async (query = '', as = w.owner) => (await page(query, as)).events;
  const actionsOf = async (query = '') => (await events(query)).map((e) => e.action);
  const last = async (): Promise<AuditEvent> => {
    const all = await events();
    if (!all[0]) throw new Error('no audit events');
    return all[0];
  };
  const ownerId = () => w.id('owner@example.com');

  describe('who can read it', () => {
    it('lets owners and admins read, and refuses members and viewers with 403', async () => {
      expect((await w.owner.get(url())).status).toBe(200);
      expect((await w.people.admin.get(url())).status).toBe(200);
      for (const client of [w.people.member, w.people.viewer]) {
        const res = await client.get(url());
        expect(res.status).toBe(403);
        expect(((await res.json()) as ApiErrorBody).error.code).toBe('FORBIDDEN');
      }
    });

    it('needs a login, and gives 404 for a workspace you are not in', async () => {
      const anonymous = await fetch(`${w.server.url}${url()}`);
      expect(anonymous.status).toBe(401);

      const stranger = await w.userWith('stranger@example.com');
      expect((await stranger.get(url())).status).toBe(404);
    });

    it('has no way to write: POST, PUT, PATCH and DELETE are not routes', async () => {
      for (const send of [
        () => w.owner.post(url(), { action: 'project.created' }),
        () => w.owner.delete(url()),
        () => w.owner.send('PUT', url(), {}),
        () => w.owner.send('PATCH', url(), {}),
        () => w.owner.delete(url('/anything')),
      ]) {
        expect((await send()).status).toBe(404);
      }
    });
  });

  describe('listing', () => {
    it('starts with the invitations and joins that set the workspace up, newest first', async () => {
      const all = await events();
      expect(all.map((e) => e.action)).toEqual([
        'member.joined',
        'invitation.created',
        'member.joined',
        'invitation.created',
        'member.joined',
        'invitation.created',
      ]);
      expect(all.filter((e) => e.action === 'member.joined').map((e) => e.target.label)).toEqual([
        'viewer',
        'member',
        'admin',
      ]);
      expect(Object.keys(all[0] as AuditEvent).sort()).toEqual([
        'action',
        'actorId',
        'actorRole',
        'createdAt',
        'details',
        'id',
        'target',
      ]);
    });

    it('pages with a cursor, and rejects bad paging with 400', async () => {
      const first = await page('?limit=2');
      expect(first.events).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = await page(`?limit=2&cursor=${first.nextCursor}`);
      const ids = [...first.events, ...second.events].map((e) => e.id);
      expect(new Set(ids).size).toBe(ids.length);

      for (const bad of [
        '?limit=0',
        '?limit=101',
        '?limit=abc',
        '?action=nope',
        `?cursor=${'x'.repeat(65)}`,
      ]) {
        expect((await w.owner.get(url(bad))).status, bad).toBe(400);
      }
    });

    it('filters by action and by person', async () => {
      await w.owner.post('/api/w/acme/labels', { name: 'Bug' });
      await w.people.admin.post('/api/w/acme/labels', { name: 'Chore' });

      expect(await actionsOf('?action=label.created')).toEqual(['label.created', 'label.created']);
      const byAdmin = await events(`?actorId=${w.id('admin@example.com')}&action=label.created`);
      expect(byAdmin.map((e) => e.target.label)).toEqual(['Chore']);
      expect(await actionsOf('?action=task.deleted')).toEqual([]);
    });

    it("never shows another workspace's events", async () => {
      await w.owner.post('/api/w/acme/labels', { name: 'Mine' });
      const other = await w.userWith('other@example.com');
      await other.post('/api/workspaces', { name: 'Elsewhere' });
      await other.post('/api/w/elsewhere/labels', { name: 'Theirs' });

      const mine = await events('?action=label.created');
      expect(mine.map((e) => e.target.label)).toEqual(['Mine']);
      // Their own log holds only their own events
      expect((await page('', other, 'elsewhere')).events.map((e) => e.target.label)).toEqual([
        'Theirs',
      ]);
      // And acme's address is closed to them
      expect((await other.get(url())).status).toBe(404);
    });
  });

  describe('what is recorded', () => {
    it('workspace rename, with the old and new name', async () => {
      await w.owner.patch('/api/w/acme', { name: 'Acme Inc' });
      expect(await last()).toMatchObject({
        action: 'workspace.renamed',
        actorId: ownerId(),
        actorRole: 'owner',
        target: { type: 'workspace', label: 'Acme Inc' },
        details: { from: 'Acme', to: 'Acme Inc' },
      });
    });

    it('invitations created and revoked, and members who join', async () => {
      const res = await w.owner.post('/api/w/acme/invitations', {
        email: 'new@example.com',
        role: 'member',
      });
      const invitation = ((await res.json()) as { invitation: { id: string } }).invitation;
      expect(await last()).toMatchObject({
        action: 'invitation.created',
        target: { type: 'invitation', id: invitation.id, label: 'new@example.com' },
        details: { role: 'member' },
      });

      await w.owner.delete(`/api/w/acme/invitations/${invitation.id}`);
      expect(await last()).toMatchObject({
        action: 'invitation.revoked',
        target: { id: invitation.id, label: 'new@example.com' },
      });

      await w.join('joiner@example.com', 'viewer');
      expect(await last()).toMatchObject({
        action: 'member.joined',
        actorId: w.id('joiner@example.com'),
        actorRole: 'viewer',
        target: { type: 'member', id: w.id('joiner@example.com'), label: 'joiner' },
        details: { role: 'viewer' },
      });
    });

    it('role changes and removals, and a member leaving', async () => {
      const memberId = w.id('member@example.com');
      await w.owner.patch(`/api/w/acme/members/${memberId}`, { role: 'admin' });
      expect(await last()).toMatchObject({
        action: 'member.role_changed',
        target: { id: memberId, label: 'member' },
        details: { from: 'member', to: 'admin' },
      });

      // Setting the same role again changes nothing, so records nothing
      const before = (await events()).length;
      await w.owner.patch(`/api/w/acme/members/${memberId}`, { role: 'admin' });
      expect(await events()).toHaveLength(before);

      await w.owner.delete(`/api/w/acme/members/${w.id('viewer@example.com')}`);
      expect(await last()).toMatchObject({
        action: 'member.removed',
        actorId: ownerId(),
        target: { label: 'viewer' },
        details: { role: 'viewer' },
      });

      await w.people.member.delete(`/api/w/acme/members/${memberId}`);
      expect(await last()).toMatchObject({
        action: 'member.left',
        actorId: memberId,
        details: { role: 'admin' },
      });
    });

    it('project changes, column removal, task and label deletion', async () => {
      const created = await w.owner.post('/api/w/acme/projects', { key: 'WEB', name: 'Website' });
      const project = ((await created.json()) as { project: Project }).project;
      expect(await last()).toMatchObject({
        action: 'project.created',
        target: { type: 'project', id: project.id, label: 'Website' },
        details: { key: 'WEB' },
      });

      await w.owner.patch(`/api/w/acme/projects/${project.id}`, {
        name: 'Site',
        description: 'Long text',
      });
      expect(await last()).toMatchObject({
        action: 'project.updated',
        target: { label: 'Site' },
        details: { key: 'WEB', fields: 'name, description' },
      });

      const empty = project.columns.at(-1);
      if (!empty) throw new Error('no column');
      await w.owner.delete(`/api/w/acme/projects/${project.id}/columns/${empty.id}`);
      expect(await last()).toMatchObject({
        action: 'project.column_removed',
        details: { key: 'WEB', column: empty.name },
      });

      const task = (
        (await (
          await w.owner.post(`/api/w/acme/projects/${project.id}/tasks`, { title: 'Fix login' })
        ).json()) as { task: { id: string } }
      ).task;
      await w.owner.delete(`/api/w/acme/projects/${project.id}/tasks/${task.id}`);
      expect(await last()).toMatchObject({
        action: 'task.deleted',
        target: { type: 'task', id: task.id, label: 'Fix login' },
        details: { project: 'WEB', number: 1 },
      });

      await w.owner.post(`/api/w/acme/projects/${project.id}/archive`);
      expect((await last()).action).toBe('project.archived');
      await w.owner.post(`/api/w/acme/projects/${project.id}/restore`);
      expect((await last()).action).toBe('project.restored');

      const label = (
        (await (await w.owner.post('/api/w/acme/labels', { name: 'Bug' })).json()) as {
          label: { id: string };
        }
      ).label;
      expect(await last()).toMatchObject({
        action: 'label.created',
        target: { id: label.id, label: 'Bug' },
      });
      await w.owner.delete(`/api/w/acme/labels/${label.id}`);
      expect(await last()).toMatchObject({
        action: 'label.deleted',
        target: { id: label.id, label: 'Bug' },
      });
    });

    it("comments: only deleting someone else's is recorded", async () => {
      const project = (
        (await (
          await w.owner.post('/api/w/acme/projects', { key: 'WEB', name: 'Website' })
        ).json()) as {
          project: Project;
        }
      ).project;
      const task = (
        (await (
          await w.owner.post(`/api/w/acme/projects/${project.id}/tasks`, { title: 'T' })
        ).json()) as { task: { id: string } }
      ).task;
      const comments = `/api/w/acme/projects/${project.id}/tasks/${task.id}/comments`;
      const make = async (as = w.people.member, body = 'hi') =>
        ((await (await as.post(comments, { body })).json()) as { comment: { id: string } }).comment;

      const own = await make();
      const before = (await events()).length;
      await w.people.member.delete(`${comments}/${own.id}`);
      expect(await events()).toHaveLength(before); // own comment: nothing recorded

      const theirs = await make();
      await w.people.admin.delete(`${comments}/${theirs.id}`);
      expect(await last()).toMatchObject({
        action: 'comment.deleted_by_other',
        actorId: w.id('admin@example.com'),
        actorRole: 'admin',
        target: { type: 'comment', id: theirs.id },
        details: { authorId: w.id('member@example.com'), taskId: task.id },
      });
    });

    it('nothing is recorded for refused or failed actions', async () => {
      const before = (await events()).length;
      expect((await w.people.member.patch('/api/w/acme', { name: 'Nope' })).status).toBe(403);
      expect((await w.people.viewer.post('/api/w/acme/labels', { name: 'No' })).status).toBe(403);
      expect((await w.owner.post('/api/w/acme/labels', { name: '' })).status).toBe(400);
      expect((await w.owner.delete('/api/w/acme/labels/000000000000000000000000')).status).toBe(
        404,
      );
      expect(await events()).toHaveLength(before);
    });

    it('leaves out everything that could be a secret: no invitation links or emails bodies', async () => {
      await w.owner.post('/api/w/acme/invitations', {
        email: 'secret@example.com',
        role: 'member',
      });
      const json = JSON.stringify(await events());
      expect(json).not.toContain('token');
      expect(json).not.toContain('accept-invitation');
    });
  });

  describe('when the log itself breaks', () => {
    it('the action still succeeds', async () => {
      w.auth.auditStore.append = () => Promise.reject(new Error('audit database down'));
      const res = await w.owner.post('/api/w/acme/labels', { name: 'Still works' });
      expect(res.status).toBe(201);
      const list = (await (await w.owner.get('/api/w/acme/labels')).json()) as {
        labels: { name: string }[];
      };
      expect(list.labels.map((l) => l.name)).toEqual(['Still works']);
    });
  });
});
