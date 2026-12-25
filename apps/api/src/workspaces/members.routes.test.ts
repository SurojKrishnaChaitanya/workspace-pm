import type { ApiErrorBody, Member, MemberListResponse, WorkspaceMembership } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';

type Joinable = 'admin' | 'member' | 'viewer';

describe('team management', () => {
  let auth: ReturnType<typeof createTestAuth>;
  let server: TestServer;
  let owner: TestClient;
  const ids = new Map<string, string>();

  beforeEach(async () => {
    auth = createTestAuth();
    server = await startTestServer(auth.app);
    ids.clear();
    owner = await userWith('owner@example.com');
    await owner.post('/api/workspaces', { name: 'Acme' });
  });
  afterEach(async () => {
    await server.close();
  });

  async function userWith(email: string) {
    const client = new TestClient(server.url);
    await client.post('/api/auth/signup', {
      name: email.split('@')[0],
      email,
      password: 'correct horse battery',
    });
    const mail = auth.sent.findLast((m) => m.to === email && m.subject.includes('Verify'));
    if (!mail) throw new Error('no verification email');
    await client.post('/api/auth/verify-email', { token: tokenFromMail(mail) });
    const me = (await (await client.get('/api/auth/me')).json()) as { user: { id: string } };
    ids.set(email, me.user.id);
    return client;
  }

  /** Invites and accepts, so the person is a member with the given role. */
  async function join(email: string, role: Joinable, slug = 'acme', inviter = owner) {
    const client = await userWith(email);
    expect((await inviter.post(`/api/w/${slug}/invitations`, { email, role })).status).toBe(201);
    const mail = auth.sent.findLast((m) => m.to === email && m.subject.includes('invited you'));
    if (!mail) throw new Error('no invitation email');
    const res = await client.post('/api/invitations/accept', { token: tokenFromMail(mail) });
    expect(res.status).toBe(200);
    return client;
  }

  const id = (email: string) => ids.get(email) ?? 'missing';
  const errorOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error;
  const members = async (as: TestClient, slug = 'acme') =>
    ((await (await as.get(`/api/w/${slug}/members`)).json()) as MemberListResponse).members;
  const roleOf = async (email: string) =>
    (await members(owner)).find((m) => m.userId === id(email))?.role;

  describe('listing', () => {
    it('shows every role the whole team, owner first, then by name', async () => {
      const viewer = await join('zed@example.com', 'viewer');
      await join('bea@example.com', 'member');
      await join('adi@example.com', 'admin');

      const list = await members(viewer);
      expect(list.map((m) => [m.name, m.role])).toEqual([
        ['owner', 'owner'],
        ['adi', 'admin'],
        ['bea', 'member'],
        ['zed', 'viewer'],
      ]);
      expect(Object.keys(list[0] as Member).sort()).toEqual([
        'email',
        'joinedAt',
        'name',
        'role',
        'userId',
      ]);
    });

    it('never lists people from another workspace', async () => {
      await join('bea@example.com', 'member');
      const other = await userWith('other@example.com');
      await other.post('/api/workspaces', { name: 'Elsewhere' });

      expect((await members(other, 'elsewhere')).map((m) => m.name)).toEqual(['other']);
      expect((await members(owner)).map((m) => m.name)).toEqual(['owner', 'bea']);
    });

    it('answers 404, not 403, for a workspace you are not in', async () => {
      const other = await userWith('other@example.com');
      const res = await other.get('/api/w/acme/members');
      expect(res.status).toBe(404);
      expect((await errorOf(res)).code).toBe('NOT_FOUND');
    });
  });

  describe('renaming the workspace', () => {
    it('lets owners and admins rename it, keeping the address', async () => {
      const admin = await join('adi@example.com', 'admin');

      const res = await admin.patch('/api/w/acme', { name: 'Acme Corp' });
      expect(res.status).toBe(200);
      const body = (await res.json()) as WorkspaceMembership;
      expect(body.workspace).toMatchObject({ name: 'Acme Corp', slug: 'acme' });
      expect(body.role).toBe('admin');
      expect((await owner.patch('/api/w/acme', { name: 'Acme 3' })).status).toBe(200);
    });

    it('refuses members and viewers, and validates the name', async () => {
      const member = await join('bea@example.com', 'member');
      const viewer = await join('zed@example.com', 'viewer');

      expect((await member.patch('/api/w/acme', { name: 'X Corp' })).status).toBe(403);
      expect((await viewer.patch('/api/w/acme', { name: 'X Corp' })).status).toBe(403);
      expect((await owner.patch('/api/w/acme', { name: '' })).status).toBe(400);
      expect((await owner.get('/api/w/acme')).status).toBe(200);
      const after = (await (await owner.get('/api/w/acme')).json()) as WorkspaceMembership;
      expect(after.workspace.name).toBe('Acme');
    });
  });

  describe('changing roles', () => {
    it('lets the owner set any role below owner', async () => {
      await join('bea@example.com', 'member');

      expect(
        (await owner.patch(`/api/w/acme/members/${id('bea@example.com')}`, { role: 'admin' }))
          .status,
      ).toBe(204);
      expect(await roleOf('bea@example.com')).toBe('admin');
      expect(
        (await owner.patch(`/api/w/acme/members/${id('bea@example.com')}`, { role: 'viewer' }))
          .status,
      ).toBe(204);
      expect(await roleOf('bea@example.com')).toBe('viewer');
    });

    it('lets an admin move members and viewers between member and viewer only', async () => {
      const admin = await join('adi@example.com', 'admin');
      await join('bea@example.com', 'member');
      const path = `/api/w/acme/members/${id('bea@example.com')}`;

      expect((await admin.patch(path, { role: 'viewer' })).status).toBe(204);
      expect(await roleOf('bea@example.com')).toBe('viewer');
      // An admin cannot create another admin
      expect((await admin.patch(path, { role: 'admin' })).status).toBe(403);
      expect(await roleOf('bea@example.com')).toBe('viewer');
    });

    it('stops an admin touching other admins or the owner', async () => {
      const admin = await join('adi@example.com', 'admin');
      await join('bo@example.com', 'admin');

      const other = await admin.patch(`/api/w/acme/members/${id('bo@example.com')}`, {
        role: 'member',
      });
      const boss = await admin.patch(`/api/w/acme/members/${id('owner@example.com')}`, {
        role: 'member',
      });
      expect(other.status).toBe(403);
      expect(boss.status).toBe(403);
      expect(await roleOf('bo@example.com')).toBe('admin');
      expect(await roleOf('owner@example.com')).toBe('owner');
    });

    it('refuses members and viewers outright', async () => {
      const member = await join('bea@example.com', 'member');
      const viewer = await join('zed@example.com', 'viewer');
      const path = `/api/w/acme/members/${id('zed@example.com')}`;

      expect((await member.patch(path, { role: 'member' })).status).toBe(403);
      expect((await viewer.patch(path, { role: 'member' })).status).toBe(403);
    });

    it('never makes an owner, and nobody changes their own role', async () => {
      await join('bea@example.com', 'member');

      const toOwner = await owner.patch(`/api/w/acme/members/${id('bea@example.com')}`, {
        role: 'owner',
      });
      const self = await owner.patch(`/api/w/acme/members/${id('owner@example.com')}`, {
        role: 'member',
      });
      expect(toOwner.status).toBe(400);
      expect(self.status).toBe(403);
      expect(await roleOf('owner@example.com')).toBe('owner');
    });

    it('answers 404 for someone who is not in this workspace', async () => {
      await userWith('stranger@example.com');
      const res = await owner.patch(`/api/w/acme/members/${id('stranger@example.com')}`, {
        role: 'member',
      });
      expect(res.status).toBe(404);
      expect((await owner.patch('/api/w/acme/members/not-an-id', { role: 'member' })).status).toBe(
        404,
      );
    });

    it('cannot reach a member of another workspace by using this workspace address', async () => {
      const otherOwner = await userWith('o2@example.com');
      await otherOwner.post('/api/workspaces', { name: 'Elsewhere' });
      await join('bea@example.com', 'member', 'elsewhere', otherOwner);

      const res = await owner.patch(`/api/w/acme/members/${id('bea@example.com')}`, {
        role: 'viewer',
      });
      expect(res.status).toBe(404);
      expect((await members(otherOwner, 'elsewhere')).find((m) => m.name === 'bea')?.role).toBe(
        'member',
      );
    });

    it('takes effect on the very next request', async () => {
      const member = await join('bea@example.com', 'member');
      const path = `/api/w/acme/members/${id('bea@example.com')}`;
      expect((await member.patch('/api/w/acme', { name: 'Hacked' })).status).toBe(403);

      await owner.patch(path, { role: 'admin' });
      expect((await member.patch('/api/w/acme', { name: 'Allowed' })).status).toBe(200);
      await owner.patch(path, { role: 'viewer' });
      expect((await member.patch('/api/w/acme', { name: 'Denied' })).status).toBe(403);
    });
  });

  describe('removing and leaving', () => {
    it('lets the owner remove anyone, and the person loses access at once', async () => {
      const admin = await join('adi@example.com', 'admin');

      expect((await owner.delete(`/api/w/acme/members/${id('adi@example.com')}`)).status).toBe(204);
      expect((await admin.get('/api/w/acme')).status).toBe(404);
      expect((await members(owner)).map((m) => m.name)).toEqual(['owner']);
    });

    it('lets an admin remove members and viewers but not admins or the owner', async () => {
      const admin = await join('adi@example.com', 'admin');
      await join('bea@example.com', 'member');
      await join('bo@example.com', 'admin');

      expect((await admin.delete(`/api/w/acme/members/${id('bo@example.com')}`)).status).toBe(403);
      expect((await admin.delete(`/api/w/acme/members/${id('owner@example.com')}`)).status).toBe(
        403,
      );
      expect((await admin.delete(`/api/w/acme/members/${id('bea@example.com')}`)).status).toBe(204);
      expect((await members(owner)).map((m) => m.name)).toEqual(['owner', 'adi', 'bo']);
    });

    it('refuses members and viewers removing other people', async () => {
      const member = await join('bea@example.com', 'member');
      const viewer = await join('zed@example.com', 'viewer');

      expect((await member.delete(`/api/w/acme/members/${id('zed@example.com')}`)).status).toBe(
        403,
      );
      expect((await viewer.delete(`/api/w/acme/members/${id('bea@example.com')}`)).status).toBe(
        403,
      );
    });

    it('lets everyone but the owner leave', async () => {
      for (const role of ['admin', 'member', 'viewer'] as const) {
        const email = `${role}@example.com`;
        const client = await join(email, role);
        expect((await client.delete(`/api/w/acme/members/${id(email)}`)).status).toBe(204);
        expect((await client.get('/api/w/acme')).status).toBe(404);
      }
    });

    it('never lets the owner leave or be removed', async () => {
      const admin = await join('adi@example.com', 'admin');
      expect((await owner.delete(`/api/w/acme/members/${id('owner@example.com')}`)).status).toBe(
        403,
      );
      expect((await admin.delete(`/api/w/acme/members/${id('owner@example.com')}`)).status).toBe(
        403,
      );
      expect(await roleOf('owner@example.com')).toBe('owner');
    });

    it('answers 404 for someone who is not a member', async () => {
      await userWith('stranger@example.com');
      expect((await owner.delete(`/api/w/acme/members/${id('stranger@example.com')}`)).status).toBe(
        404,
      );
    });

    it('lets a removed person be invited again later', async () => {
      await join('bea@example.com', 'member');
      await owner.delete(`/api/w/acme/members/${id('bea@example.com')}`);
      const again = await owner.post('/api/w/acme/invitations', {
        email: 'bea@example.com',
        role: 'viewer',
      });
      expect(again.status).toBe(201);
    });
  });

  describe('two people acting at once', () => {
    it('answers 409 when the role changed between the check and the change', async () => {
      await join('bea@example.com', 'member');
      const target = id('bea@example.com');
      const info = auth.workspaceStore;
      const acme = await info.findBySlug('acme');
      if (!acme) throw new Error('no workspace');

      // Simulates a second admin changing the role right after our service read it
      const realUpdate = info.updateMemberRole.bind(info);
      info.updateMemberRole = async (input) => {
        await realUpdate({ ...input, from: input.from, to: 'viewer' });
        return realUpdate(input);
      };

      const res = await owner.patch(`/api/w/acme/members/${target}`, { role: 'admin' });
      expect(res.status).toBe(409);
      expect((await errorOf(res)).code).toBe('CONFLICT');
      expect(await roleOf('bea@example.com')).toBe('viewer');
    });

    it('answers 409 when removing someone whose role just changed', async () => {
      await join('bea@example.com', 'member');
      const info = auth.workspaceStore;
      const realRemove = info.removeMember.bind(info);
      info.removeMember = async (input) => {
        await info.updateMemberRole({ ...input, from: 'member', to: 'admin' });
        return realRemove(input);
      };

      const res = await owner.delete(`/api/w/acme/members/${id('bea@example.com')}`);
      expect(res.status).toBe(409);
      expect(await roleOf('bea@example.com')).toBe('admin');
    });
  });
});
