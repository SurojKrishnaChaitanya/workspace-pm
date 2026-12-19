import type {
  ApiErrorBody,
  InvitationListResponse,
  InvitationResponse,
  WorkspaceMembership,
} from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';

const DAY = 24 * 60 * 60_000;

describe('invitations', () => {
  let current: Date;
  let auth: ReturnType<typeof createTestAuth>;
  let server: TestServer;
  let owner: TestClient;

  beforeEach(async () => {
    current = new Date('2026-01-01T00:00:00Z');
    auth = createTestAuth({ now: () => current });
    server = await startTestServer(auth.app);
    owner = await userWith('owner@example.com');
    await owner.post('/api/workspaces', { name: 'Acme' });
  });
  afterEach(async () => {
    await server.close();
  });

  async function userWith(email: string, { verified = true } = {}) {
    const client = new TestClient(server.url);
    await client.post('/api/auth/signup', {
      name: email.split('@')[0],
      email,
      password: 'correct horse battery',
    });
    if (verified) {
      const mail = auth.sent.findLast((m) => m.to === email && m.subject.includes('Verify'));
      if (!mail) throw new Error('no verification email');
      await client.post('/api/auth/verify-email', { token: tokenFromMail(mail) });
    }
    return client;
  }

  const errorOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error;
  const inviteMails = (email: string) =>
    auth.sent.filter((m) => m.to === email && m.subject.includes('invited you'));

  /** The owner invites; returns the emailed token. */
  async function invite(email: string, role = 'member', as: TestClient = owner, slug = 'acme') {
    const res = await as.post(`/api/w/${slug}/invitations`, { email, role });
    expect(res.status).toBe(201);
    const mail = inviteMails(email).at(-1);
    if (!mail) throw new Error('no invitation email');
    return { token: tokenFromMail(mail), body: (await res.json()) as InvitationResponse };
  }

  /** Invite and accept, giving back a signed-in member with the given role. */
  async function memberWith(email: string, role: 'admin' | 'member' | 'viewer') {
    const client = await userWith(email);
    const { token } = await invite(email, role);
    expect((await client.post('/api/invitations/accept', { token })).status).toBe(200);
    return client;
  }

  describe('sending', () => {
    it('emails a link, and the response never contains the secret token', async () => {
      const { token, body } = await invite('new@example.com', 'viewer');

      expect(body.invitation).toMatchObject({ email: 'new@example.com', role: 'viewer' });
      expect(Object.keys(body.invitation).sort()).toEqual([
        'createdAt',
        'email',
        'expiresAt',
        'id',
        'role',
      ]);
      expect(JSON.stringify(body)).not.toContain(token);
      const mail = inviteMails('new@example.com')[0];
      expect(mail?.text).toContain('http://localhost:5173/accept-invitation?token=');
      expect(mail?.subject).toContain('Acme');
    });

    it('expires after 7 days', async () => {
      const { body } = await invite('new@example.com');

      expect(body.invitation.expiresAt).toBe('2026-01-08T00:00:00.000Z');
    });

    it('defaults to member and normalises the email address', async () => {
      const res = await owner.post('/api/w/acme/invitations', { email: '  New@Example.COM ' });
      const body = (await res.json()) as InvitationResponse;

      expect(body.invitation).toMatchObject({ email: 'new@example.com', role: 'member' });
    });

    it.each([['owner'], ['superuser'], ['']])('refuses the role %j', async (role) => {
      const res = await owner.post('/api/w/acme/invitations', { email: 'a@example.com', role });

      expect(res.status).toBe(400);
    });

    it('refuses an invalid email', async () => {
      const res = await owner.post('/api/w/acme/invitations', { email: 'nope' });

      expect(res.status).toBe(400);
    });

    it('replaces an earlier invitation to the same address: only the newest link works', async () => {
      const first = await invite('new@example.com');
      const second = await invite('new@example.com');
      const invitee = await userWith('new@example.com');

      expect((await invitee.post('/api/invitations/accept', { token: first.token })).status).toBe(
        400,
      );
      expect((await invitee.post('/api/invitations/accept', { token: second.token })).status).toBe(
        200,
      );
    });

    it('does not keep the invitation when the email cannot be sent', async () => {
      const failing = createTestAuth({
        mailer: { send: () => Promise.reject(new Error('mail down')) },
      });
      const user = await failing.store.users.create({
        email: 'u@example.com',
        name: 'U',
        passwordHash: 'h',
      });
      const { workspace } = await failing.workspaceStore.createWithOwner({
        name: 'X',
        slug: 'x',
        ownerId: user.id,
      });
      const actor = {
        userId: user.id,
        role: 'owner' as const,
        workspace: { id: workspace.id, name: 'X' },
      };

      await expect(
        failing.invitations.invite(actor, { email: 'a@example.com', role: 'member' }),
      ).rejects.toThrow('mail down');

      expect(await failing.invitations.list(actor)).toEqual([]);
    });
  });

  describe('who may manage invitations', () => {
    it('lets an admin invite members and viewers', async () => {
      const admin = await memberWith('admin@example.com', 'admin');

      const res = await admin.post('/api/w/acme/invitations', {
        email: 'x@example.com',
        role: 'member',
      });

      expect(res.status).toBe(201);
    });

    it('does not let an admin invite another admin, or remove an admin invitation', async () => {
      const admin = await memberWith('admin@example.com', 'admin');
      const adminInvite = await invite('boss@example.com', 'admin');

      const create = await admin.post('/api/w/acme/invitations', {
        email: 'x@example.com',
        role: 'admin',
      });
      const remove = await admin.send(
        'DELETE',
        `/api/w/acme/invitations/${adminInvite.body.invitation.id}`,
      );

      expect(create.status).toBe(403);
      expect(remove.status).toBe(403);
      // the owner can still see it pending
      const list = (await (
        await owner.get('/api/w/acme/invitations')
      ).json()) as InvitationListResponse;
      expect(list.invitations.map((i) => i.email)).toContain('boss@example.com');
    });

    it.each(['member', 'viewer'] as const)(
      'does not let a %s list, send or revoke',
      async (role) => {
        const person = await memberWith(`${role}@example.com`, role);
        const pending = await invite('x@example.com');

        expect((await person.get('/api/w/acme/invitations')).status).toBe(403);
        expect(
          (await person.post('/api/w/acme/invitations', { email: 'y@example.com', role: 'member' }))
            .status,
        ).toBe(403);
        expect(
          (await person.send('DELETE', `/api/w/acme/invitations/${pending.body.invitation.id}`))
            .status,
        ).toBe(403);
      },
    );

    it('needs login', async () => {
      const stranger = new TestClient(server.url);

      expect((await stranger.get('/api/w/acme/invitations')).status).toBe(401);
      expect(
        (await stranger.post('/api/invitations/accept', { token: 'x'.repeat(30) })).status,
      ).toBe(401);
    });
  });

  describe('listing and revoking', () => {
    it('lists pending invitations only', async () => {
      const a = await invite('a@example.com');
      await invite('b@example.com');
      await owner.send('DELETE', `/api/w/acme/invitations/${a.body.invitation.id}`);

      const body = (await (
        await owner.get('/api/w/acme/invitations')
      ).json()) as InvitationListResponse;

      expect(body.invitations.map((i) => i.email)).toEqual(['b@example.com']);
    });

    it('revoking makes the emailed link stop working', async () => {
      const { token, body } = await invite('new@example.com');
      const invitee = await userWith('new@example.com');

      const res = await owner.send('DELETE', `/api/w/acme/invitations/${body.invitation.id}`);

      expect(res.status).toBe(204);
      expect((await invitee.post('/api/invitations/accept', { token })).status).toBe(400);
    });

    it('answers 404 when revoking something that is gone or unknown', async () => {
      const { body } = await invite('new@example.com');
      await owner.send('DELETE', `/api/w/acme/invitations/${body.invitation.id}`);

      const again = await owner.send('DELETE', `/api/w/acme/invitations/${body.invitation.id}`);
      const unknown = await owner.send('DELETE', '/api/w/acme/invitations/not-an-id');

      expect(again.status).toBe(404);
      expect(unknown.status).toBe(404);
    });
  });

  describe('accepting', () => {
    it('adds the invited person to the workspace with the invited role', async () => {
      const invitee = await userWith('new@example.com');
      const { token } = await invite('new@example.com', 'viewer');

      const res = await invitee.post('/api/invitations/accept', { token });
      const body = (await res.json()) as WorkspaceMembership;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({ role: 'viewer', workspace: { slug: 'acme', name: 'Acme' } });
      const inside = (await (await invitee.get('/api/w/acme')).json()) as WorkspaceMembership;
      expect(inside.role).toBe('viewer');
      const list = (await (await invitee.get('/api/workspaces')).json()) as {
        workspaces: unknown[];
      };
      expect(list.workspaces).toHaveLength(1);
    });

    it('works once', async () => {
      const invitee = await userWith('new@example.com');
      const { token } = await invite('new@example.com');
      await invitee.post('/api/invitations/accept', { token });

      const again = await invitee.post('/api/invitations/accept', { token });

      expect(again.status).toBe(400);
    });

    // Login sessions are short, so after jumping ahead in time the person signs in again
    const signInAgain = async (email: string) => {
      const client = new TestClient(server.url);
      await client.post('/api/auth/login', { email, password: 'correct horse battery' });
      return client;
    };

    it('still works just before 7 days have passed', async () => {
      await userWith('new@example.com');
      const { token } = await invite('new@example.com');
      current = new Date(current.getTime() + 7 * DAY - 60_000);

      const invitee = await signInAgain('new@example.com');

      expect((await invitee.post('/api/invitations/accept', { token })).status).toBe(200);
    });

    it('fails after 7 days', async () => {
      await userWith('new@example.com');
      const { token } = await invite('new@example.com');
      current = new Date(current.getTime() + 7 * DAY + 1000);

      const invitee = await signInAgain('new@example.com');
      const res = await invitee.post('/api/invitations/accept', { token });

      expect(res.status).toBe(400);
      expect((await errorOf(res)).message).toContain('invalid or has expired');
    });

    it('gives the same answer for an unknown token as for an expired or used one', async () => {
      const invitee = await userWith('new@example.com');

      const unknown = await invitee.post('/api/invitations/accept', { token: 'z'.repeat(43) });

      expect(unknown.status).toBe(400);
      expect((await errorOf(unknown)).message).toBe('This invitation is invalid or has expired');
    });

    it('refuses a logged-in user whose email is different, and keeps the invitation usable', async () => {
      const intruder = await userWith('intruder@example.com');
      const invitee = await userWith('new@example.com');
      const { token } = await invite('new@example.com');

      const res = await intruder.post('/api/invitations/accept', { token });

      expect(res.status).toBe(403);
      expect((await intruder.get('/api/w/acme')).status).toBe(404);
      expect((await invitee.post('/api/invitations/accept', { token })).status).toBe(200);
    });

    it('requires a verified email', async () => {
      const invitee = await userWith('new@example.com', { verified: false });
      const { token } = await invite('new@example.com');

      const res = await invitee.post('/api/invitations/accept', { token });

      expect(res.status).toBe(403);
    });

    it('answers 409 for someone who is already a member', async () => {
      await memberWith('new@example.com', 'member');
      const again = await invite('new@example.com', 'admin');
      const member = new TestClient(server.url);
      await member.post('/api/auth/login', {
        email: 'new@example.com',
        password: 'correct horse battery',
      });

      const res = await member.post('/api/invitations/accept', { token: again.token });

      expect(res.status).toBe(409);
      // ...and their role was not changed by it
      expect(((await (await member.get('/api/w/acme')).json()) as WorkspaceMembership).role).toBe(
        'member',
      );
    });

    it('rejects junk tokens', async () => {
      const invitee = await userWith('new@example.com');

      expect((await invitee.post('/api/invitations/accept', { token: 'short' })).status).toBe(400);
      expect((await invitee.post('/api/invitations/accept', {})).status).toBe(400);
    });
  });

  describe('isolation between workspaces', () => {
    it("cannot list or revoke another workspace's invitations through your own workspace", async () => {
      const ravi = await userWith('ravi@example.com');
      await ravi.post('/api/workspaces', { name: 'Beta' });
      const acmeInvite = await invite('x@example.com');

      // Ravi is not in Acme: 404 at the door
      expect((await ravi.get('/api/w/acme/invitations')).status).toBe(404);
      // Ravi is owner of Beta, but Acme's invitation id is not visible from there
      const viaBeta = await ravi.send(
        'DELETE',
        `/api/w/beta/invitations/${acmeInvite.body.invitation.id}`,
      );
      expect(viaBeta.status).toBe(404);
      // and it is still pending in Acme
      const list = (await (
        await owner.get('/api/w/acme/invitations')
      ).json()) as InvitationListResponse;
      expect(list.invitations).toHaveLength(1);
    });

    it('lets the same person be invited to two workspaces independently', async () => {
      const ravi = await userWith('ravi@example.com');
      await ravi.post('/api/workspaces', { name: 'Beta' });
      const invitee = await userWith('new@example.com');
      const a = await invite('new@example.com', 'viewer');
      const b = await invite('new@example.com', 'admin', ravi, 'beta');

      await invitee.post('/api/invitations/accept', { token: a.token });
      await invitee.post('/api/invitations/accept', { token: b.token });

      expect(((await (await invitee.get('/api/w/acme')).json()) as WorkspaceMembership).role).toBe(
        'viewer',
      );
      expect(((await (await invitee.get('/api/w/beta')).json()) as WorkspaceMembership).role).toBe(
        'admin',
      );
    });
  });
});
