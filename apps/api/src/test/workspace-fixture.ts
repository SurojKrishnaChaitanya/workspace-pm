import { expect } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from './auth-helpers.js';
import type { TestAuthOptions } from './auth-helpers.js';
import { startTestServer } from './helpers.js';

export type Joinable = 'admin' | 'member' | 'viewer';

/**
 * A running API with a workspace "acme" and one person in each role:
 * owner@, admin@, member@ and viewer@example.com, all signed in. Call `close()` afterwards.
 */
export async function setupWorkspace(options: TestAuthOptions = {}) {
  const auth = createTestAuth(options);
  const server = await startTestServer(auth.app);
  const ids = new Map<string, string>();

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

  async function join(email: string, role: Joinable, slug: string, inviter: TestClient) {
    const client = await userWith(email);
    await inviter.post(`/api/w/${slug}/invitations`, { email, role });
    const mail = auth.sent.findLast((m) => m.to === email && m.subject.includes('invited you'));
    if (!mail) throw new Error('no invitation email');
    const res = await client.post('/api/invitations/accept', { token: tokenFromMail(mail) });
    expect(res.status).toBe(200);
    return client;
  }

  const owner = await userWith('owner@example.com');
  const created = await owner.post('/api/workspaces', { name: 'Acme' });
  const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
  const people = {
    admin: await join('admin@example.com', 'admin', 'acme', owner),
    member: await join('member@example.com', 'member', 'acme', owner),
    viewer: await join('viewer@example.com', 'viewer', 'acme', owner),
  };

  return {
    auth,
    server,
    owner,
    people,
    workspaceId,
    userWith,
    /** Adds a person to a workspace with a role (default: acme, invited by the owner). */
    join: (email: string, role: Joinable, slug = 'acme', inviter = owner) =>
      join(email, role, slug, inviter),
    /** The user id of someone created through this fixture. */
    id: (email: string) => ids.get(email) ?? 'missing',
    close: () => server.close(),
  };
}

export type WorkspaceFixture = Awaited<ReturnType<typeof setupWorkspace>>;
