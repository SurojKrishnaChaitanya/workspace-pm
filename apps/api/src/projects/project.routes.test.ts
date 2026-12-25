import type { ApiErrorBody, Project, ProjectListResponse, ProjectResponse } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';

type Joinable = 'admin' | 'member' | 'viewer';

describe('projects', () => {
  let auth: ReturnType<typeof createTestAuth>;
  let server: TestServer;
  let owner: TestClient;
  let people: Record<Joinable, TestClient>;

  beforeEach(async () => {
    auth = createTestAuth();
    server = await startTestServer(auth.app);
    owner = await userWith('owner@example.com');
    await owner.post('/api/workspaces', { name: 'Acme' });
    people = {
      admin: await join('admin@example.com', 'admin'),
      member: await join('member@example.com', 'member'),
      viewer: await join('viewer@example.com', 'viewer'),
    };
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
    return client;
  }

  async function join(email: string, role: Joinable, slug = 'acme', inviter = owner) {
    const client = await userWith(email);
    await inviter.post(`/api/w/${slug}/invitations`, { email, role });
    const mail = auth.sent.findLast((m) => m.to === email && m.subject.includes('invited you'));
    if (!mail) throw new Error('no invitation email');
    expect(
      (await client.post('/api/invitations/accept', { token: tokenFromMail(mail) })).status,
    ).toBe(200);
    return client;
  }

  const errorOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error;
  const projectOf = async (res: Response) => ((await res.json()) as ProjectResponse).project;
  const base = (slug = 'acme') => `/api/w/${slug}/projects`;

  async function create(as: TestClient = owner, key = 'WEB', name = 'Website', slug = 'acme') {
    const res = await as.post(base(slug), { name, key });
    expect(res.status).toBe(201);
    return projectOf(res);
  }
  const names = (project: Project) => project.columns.map((c) => c.name);
  const reload = async (id: string, as: TestClient = owner) =>
    projectOf(await as.get(`${base()}/${id}`));

  describe('creating', () => {
    it('creates a project with the three default columns, active', async () => {
      const res = await owner.post(base(), {
        name: '  Website  ',
        key: 'web',
        description: 'The site',
      });
      const project = await projectOf(res);

      expect(res.status).toBe(201);
      expect(project).toMatchObject({
        name: 'Website', // trimmed
        key: 'WEB', // stored in capitals
        description: 'The site',
        archivedAt: null,
      });
      expect(names(project)).toEqual(['To do', 'In progress', 'Done']);
      expect(project.createdBy).toBeTruthy();
      expect(Object.keys(project).sort()).toEqual([
        'archivedAt',
        'columns',
        'createdAt',
        'createdBy',
        'description',
        'id',
        'key',
        'name',
      ]);
    });

    it('lets owners and admins create, and refuses members and viewers', async () => {
      expect((await people.admin.post(base(), { name: 'A', key: 'AAA' })).status).toBe(201);
      expect((await owner.post(base(), { name: 'B', key: 'BBB' })).status).toBe(201);
      expect((await people.member.post(base(), { name: 'C', key: 'CCC' })).status).toBe(403);
      expect((await people.viewer.post(base(), { name: 'D', key: 'DDD' })).status).toBe(403);
      expect(
        ((await (await owner.get(base())).json()) as ProjectListResponse).projects,
      ).toHaveLength(2);
    });

    it.each([
      ['no name', { key: 'WEB' }],
      ['an empty name', { name: '   ', key: 'WEB' }],
      ['a name that is too long', { name: 'x'.repeat(81), key: 'WEB' }],
      ['no key', { name: 'Site' }],
      ['a key that is too short', { name: 'Site', key: 'W' }],
      ['a key that is too long', { name: 'Site', key: 'ABCDEFG' }],
      ['a key starting with a digit', { name: 'Site', key: '1AB' }],
      ['a key with symbols', { name: 'Site', key: 'W-B' }],
      [
        'a description that is too long',
        { name: 'Site', key: 'WEB', description: 'x'.repeat(2001) },
      ],
    ])('rejects %s', async (_label, body) => {
      const res = await owner.post(base(), body);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('VALIDATION_ERROR');
    });

    it('does not let the client choose the creator, columns or archive state', async () => {
      const res = await owner.post(base(), {
        name: 'Site',
        key: 'WEB',
        createdBy: 'someone-else',
        columns: [{ name: 'Mine' }],
        archivedAt: '2020-01-01T00:00:00Z',
        tenantId: 'other',
      });
      const project = await projectOf(res);

      expect(names(project)).toEqual(['To do', 'In progress', 'Done']);
      expect(project.archivedAt).toBeNull();
      expect(project.createdBy).not.toBe('someone-else');
    });

    it('refuses a second project with the same key, in any case, with 409', async () => {
      await create(owner, 'WEB');
      const res = await owner.post(base(), { name: 'Other', key: 'web' });

      expect(res.status).toBe(409);
      expect((await errorOf(res)).code).toBe('CONFLICT');
    });

    it('allows the same key in a different workspace', async () => {
      await create(owner, 'WEB');
      const other = await userWith('other@example.com');
      await other.post('/api/workspaces', { name: 'Elsewhere' });

      expect((await other.post(base('elsewhere'), { name: 'Site', key: 'WEB' })).status).toBe(201);
    });
  });

  describe('reading', () => {
    it('lets every role list and open projects', async () => {
      const project = await create();

      for (const client of [owner, ...Object.values(people)]) {
        const list = (await (await client.get(base())).json()) as ProjectListResponse;
        expect(list.projects.map((p) => p.id)).toEqual([project.id]);
        expect((await client.get(`${base()}/${project.id}`)).status).toBe(200);
      }
    });

    it('lists active projects by name, and archived ones only when asked', async () => {
      const zeta = await create(owner, 'ZZZ', 'Zeta');
      await create(owner, 'AAA', 'Alpha');
      const old = await create(owner, 'OLD', 'Old');
      await owner.post(`${base()}/${old.id}/archive`);

      const active = (await (await owner.get(base())).json()) as ProjectListResponse;
      const archived = (await (
        await owner.get(`${base()}?archived=true`)
      ).json()) as ProjectListResponse;

      expect(active.projects.map((p) => p.name)).toEqual(['Alpha', 'Zeta']);
      expect(archived.projects.map((p) => p.id)).toEqual([old.id]);
      expect(active.projects.some((p) => p.id === zeta.id)).toBe(true);
      expect((await owner.get(`${base()}?archived=maybe`)).status).toBe(400);
    });

    it('answers 404 for an unknown project and for text that is not an id', async () => {
      expect((await owner.get(`${base()}/64b7f0c2a1b2c3d4e5f60718`)).status).toBe(404);
      expect((await owner.get(`${base()}/not-an-id`)).status).toBe(404);
    });
  });

  describe('other workspaces', () => {
    it("never shows or touches another workspace's project, whatever the route", async () => {
      const mine = await create(owner, 'WEB');
      const stranger = await userWith('stranger@example.com');
      await stranger.post('/api/workspaces', { name: 'Elsewhere' });
      const column = mine.columns[0]?.id ?? '';
      const theirBase = base('elsewhere');

      const attempts = [
        stranger.get(`${theirBase}/${mine.id}`),
        stranger.patch(`${theirBase}/${mine.id}`, { name: 'Hijacked' }),
        stranger.post(`${theirBase}/${mine.id}/archive`),
        stranger.post(`${theirBase}/${mine.id}/restore`),
        stranger.post(`${theirBase}/${mine.id}/columns`, { name: 'Evil' }),
        stranger.patch(`${theirBase}/${mine.id}/columns/${column}`, { name: 'Evil' }),
        stranger.delete(`${theirBase}/${mine.id}/columns/${column}`),
        stranger.send('PUT', `${theirBase}/${mine.id}/columns/order`, {
          columnIds: mine.columns.map((c) => c.id),
        }),
      ];
      for (const res of await Promise.all(attempts)) expect(res.status).toBe(404);

      expect(
        ((await (await stranger.get(theirBase)).json()) as ProjectListResponse).projects,
      ).toEqual([]);
      expect(await reload(mine.id)).toEqual(mine);
    });

    it('answers 404 (not 403) to someone outside the workspace', async () => {
      const mine = await create();
      const outsider = await userWith('outsider@example.com');

      expect((await outsider.get(`${base()}/${mine.id}`)).status).toBe(404);
      expect((await outsider.post(base(), { name: 'X', key: 'XXX' })).status).toBe(404);
    });

    it('does not let a member of two workspaces reach a project through the wrong one', async () => {
      const other = await userWith('other@example.com');
      await other.post('/api/workspaces', { name: 'Elsewhere' });
      const theirs = await create(other, 'THEIR', 'Theirs', 'elsewhere');
      const both = await join('both@example.com', 'admin', 'elsewhere', other);
      await owner.post('/api/w/acme/invitations', { email: 'both@example.com', role: 'admin' });
      const mail = auth.sent.findLast(
        (m) => m.to === 'both@example.com' && m.subject.includes('invited you'),
      );
      await both.post('/api/invitations/accept', { token: tokenFromMail(mail as never) });

      // Their project is reachable through its own workspace, but not through Acme
      expect((await both.get(`${base('elsewhere')}/${theirs.id}`)).status).toBe(200);
      expect((await both.get(`${base('acme')}/${theirs.id}`)).status).toBe(404);
    });
  });

  describe('editing', () => {
    it('renames and re-describes, leaving the key and columns alone', async () => {
      const project = await create();

      const res = await people.admin.patch(`${base()}/${project.id}`, {
        name: 'Site',
        description: 'New',
      });
      const changed = await projectOf(res);

      expect(res.status).toBe(200);
      expect(changed).toMatchObject({ name: 'Site', description: 'New', key: 'WEB' });
      expect(changed.columns).toEqual(project.columns);
    });

    it('never changes the key, even if sent', async () => {
      const project = await create();
      await owner.patch(`${base()}/${project.id}`, { name: 'Site', key: 'HACK' });
      expect((await reload(project.id)).key).toBe('WEB');
    });

    it('rejects an empty or invalid change', async () => {
      const project = await create();
      expect((await owner.patch(`${base()}/${project.id}`, {})).status).toBe(400);
      expect((await owner.patch(`${base()}/${project.id}`, { name: '  ' })).status).toBe(400);
    });

    it('refuses members and viewers', async () => {
      const project = await create();
      for (const role of ['member', 'viewer'] as const) {
        expect((await people[role].patch(`${base()}/${project.id}`, { name: 'No' })).status).toBe(
          403,
        );
      }
      expect((await reload(project.id)).name).toBe('Website');
    });
  });

  describe('archiving', () => {
    it('archives and restores for owners and admins', async () => {
      const project = await create();

      const archived = await projectOf(await people.admin.post(`${base()}/${project.id}/archive`));
      expect(archived.archivedAt).not.toBeNull();
      const restored = await projectOf(await owner.post(`${base()}/${project.id}/restore`));
      expect(restored.archivedAt).toBeNull();
    });

    it('refuses members and viewers', async () => {
      const project = await create();
      for (const role of ['member', 'viewer'] as const) {
        expect((await people[role].post(`${base()}/${project.id}/archive`)).status).toBe(403);
      }
      await owner.post(`${base()}/${project.id}/archive`);
      for (const role of ['member', 'viewer'] as const) {
        expect((await people[role].post(`${base()}/${project.id}/restore`)).status).toBe(403);
      }
      expect((await reload(project.id)).archivedAt).not.toBeNull();
    });

    it('keeps an archived project readable but read-only, until restored', async () => {
      const project = await create();
      const column = project.columns[0]?.id ?? '';
      await owner.post(`${base()}/${project.id}/archive`);

      expect((await owner.get(`${base()}/${project.id}`)).status).toBe(200);
      const attempts = [
        owner.patch(`${base()}/${project.id}`, { name: 'X' }),
        owner.post(`${base()}/${project.id}/columns`, { name: 'X' }),
        owner.patch(`${base()}/${project.id}/columns/${column}`, { name: 'X' }),
        owner.delete(`${base()}/${project.id}/columns/${column}`),
        owner.send('PUT', `${base()}/${project.id}/columns/order`, {
          columnIds: project.columns.map((c) => c.id),
        }),
      ];
      for (const res of await Promise.all(attempts)) {
        expect(res.status).toBe(409);
        expect((await errorOf(res)).message).toMatch(/archived/i);
      }

      await owner.post(`${base()}/${project.id}/restore`);
      expect((await owner.patch(`${base()}/${project.id}`, { name: 'Back' })).status).toBe(200);
    });

    it('keeps the key reserved while archived', async () => {
      const project = await create(owner, 'WEB');
      await owner.post(`${base()}/${project.id}/archive`);
      expect((await owner.post(base(), { name: 'Again', key: 'WEB' })).status).toBe(409);
    });
  });

  describe('columns', () => {
    it('adds a column at the end', async () => {
      const project = await create();
      const res = await people.admin.post(`${base()}/${project.id}/columns`, { name: ' Review ' });

      expect(res.status).toBe(201);
      expect(names(await projectOf(res))).toEqual(['To do', 'In progress', 'Done', 'Review']);
    });

    it('refuses duplicate names (any case), too many columns, and bad names', async () => {
      const project = await create();
      const add = (name: string) => owner.post(`${base()}/${project.id}/columns`, { name });

      expect((await add('to DO')).status).toBe(409);
      expect((await add('')).status).toBe(400);
      expect((await add('x'.repeat(41))).status).toBe(400);

      for (let i = 4; i <= 12; i++) expect((await add(`Col ${i}`)).status).toBe(201);
      const full = await add('One too many');
      expect(full.status).toBe(409);
      expect((await errorOf(full)).message).toMatch(/at most 12/);
    });

    it('renames a column, keeping its id; refuses a clash with another column', async () => {
      const project = await create();
      const doing = project.columns[1];

      const res = await owner.patch(`${base()}/${project.id}/columns/${doing?.id}`, {
        name: 'Doing',
      });
      const changed = await projectOf(res);
      expect(names(changed)).toEqual(['To do', 'Doing', 'Done']);
      expect(changed.columns[1]?.id).toBe(doing?.id);

      expect(
        (await owner.patch(`${base()}/${project.id}/columns/${doing?.id}`, { name: 'done' }))
          .status,
      ).toBe(409);
      // Changing only the case of its own name is fine
      expect(
        (await owner.patch(`${base()}/${project.id}/columns/${doing?.id}`, { name: 'DOING' }))
          .status,
      ).toBe(200);
    });

    it('answers 404 for a column that is not in the project', async () => {
      const first = await create(owner, 'AAA');
      const second = await create(owner, 'BBB');
      const foreign = second.columns[0]?.id ?? '';

      expect(
        (await owner.patch(`${base()}/${first.id}/columns/${foreign}`, { name: 'X' })).status,
      ).toBe(404);
      expect((await owner.delete(`${base()}/${first.id}/columns/${foreign}`)).status).toBe(404);
      expect((await owner.delete(`${base()}/${first.id}/columns/not-an-id`)).status).toBe(404);
      expect(names(await reload(second.id))).toEqual(['To do', 'In progress', 'Done']);
    });

    it('removes a column, but never the last one', async () => {
      const project = await create();
      let current = project;

      for (const column of project.columns.slice(0, 2)) {
        const res = await owner.delete(`${base()}/${project.id}/columns/${column.id}`);
        expect(res.status).toBe(200);
        current = await projectOf(res);
      }
      expect(names(current)).toEqual(['Done']);

      const last = await owner.delete(`${base()}/${project.id}/columns/${current.columns[0]?.id}`);
      expect(last.status).toBe(409);
      expect(names(await reload(project.id))).toEqual(['Done']);
    });

    it('reorders columns', async () => {
      const project = await create();
      const [a, b, c] = project.columns.map((col) => col.id);

      const res = await owner.send('PUT', `${base()}/${project.id}/columns/order`, {
        columnIds: [c, a, b],
      });

      expect(res.status).toBe(200);
      expect(names(await projectOf(res))).toEqual(['Done', 'To do', 'In progress']);
      expect(names(await reload(project.id))).toEqual(['Done', 'To do', 'In progress']);
    });

    it('refuses a reorder that is not exactly the current columns', async () => {
      const project = await create();
      const [a, b] = project.columns.map((col) => col.id);
      const put = (columnIds: string[]) =>
        owner.send('PUT', `${base()}/${project.id}/columns/order`, { columnIds });

      expect((await put([a ?? '', b ?? ''])).status).toBe(409); // one missing
      expect((await put([a ?? '', a ?? '', b ?? ''])).status).toBe(409); // repeated
      expect((await put([a ?? '', b ?? '', '64b7f0c2a1b2c3d4e5f60718'])).status).toBe(409); // invented
      expect((await put([])).status).toBe(400);
      expect(names(await reload(project.id))).toEqual(['To do', 'In progress', 'Done']);
    });

    it('lets only owners and admins manage columns', async () => {
      const project = await create();
      const column = project.columns[0]?.id ?? '';

      for (const role of ['member', 'viewer'] as const) {
        const client = people[role];
        expect((await client.post(`${base()}/${project.id}/columns`, { name: 'X' })).status).toBe(
          403,
        );
        expect(
          (await client.patch(`${base()}/${project.id}/columns/${column}`, { name: 'X' })).status,
        ).toBe(403);
        expect((await client.delete(`${base()}/${project.id}/columns/${column}`)).status).toBe(403);
        expect(
          (
            await client.send('PUT', `${base()}/${project.id}/columns/order`, {
              columnIds: project.columns.map((c) => c.id),
            })
          ).status,
        ).toBe(403);
      }
      expect(await reload(project.id)).toEqual(project);
    });
  });

  describe('two people acting at once', () => {
    it('answers 409 when the columns changed between the reorder check and the write', async () => {
      const project = await create();
      const ids = project.columns.map((c) => c.id);

      // Someone adds a column just after the service reads the project, before it writes
      const realReorder = auth.projectStore.reorderColumns.bind(auth.projectStore);
      auth.projectStore.reorderColumns = async (id, columnIds, rev) => {
        await auth.projectStore.addColumn(id, 'Sneaky', 0);
        return realReorder(id, columnIds, rev);
      };

      const res = await owner.send('PUT', `${base()}/${project.id}/columns/order`, {
        columnIds: [...ids].reverse(),
      });

      expect(res.status).toBe(409);
      expect(names(await reload(project.id))).toEqual(['To do', 'In progress', 'Done', 'Sneaky']);
    });

    it('does not lose a column when two people add one at the same moment', async () => {
      const project = await create();
      const [one, two] = await Promise.all([
        owner.post(`${base()}/${project.id}/columns`, { name: 'Alpha' }),
        people.admin.post(`${base()}/${project.id}/columns`, { name: 'Beta' }),
      ]);

      expect([one.status, two.status]).toEqual([201, 201]);
      expect(names(await reload(project.id)).sort()).toEqual(
        ['Alpha', 'Beta', 'Done', 'In progress', 'To do'].sort(),
      );
    });
  });
});
