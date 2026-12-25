import type {
  ApiErrorBody,
  Project,
  ProjectResponse,
  Task,
  TaskListResponse,
  TaskResponse,
} from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';

type Joinable = 'admin' | 'member' | 'viewer';

describe('tasks', () => {
  let auth: ReturnType<typeof createTestAuth>;
  let server: TestServer;
  let owner: TestClient;
  let people: Record<Joinable, TestClient>;
  const ids = new Map<string, string>();
  let web: Project; // project WEB
  let api: Project; // project API

  beforeEach(async () => {
    auth = createTestAuth();
    server = await startTestServer(auth.app);
    ids.clear();
    owner = await userWith('owner@example.com');
    await owner.post('/api/workspaces', { name: 'Acme' });
    people = {
      admin: await join('admin@example.com', 'admin'),
      member: await join('member@example.com', 'member'),
      viewer: await join('viewer@example.com', 'viewer'),
    };
    web = await createProject('WEB', 'Website');
    api = await createProject('API', 'Backend');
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

  async function createProject(key: string, name: string, slug = 'acme', as = owner) {
    const res = await as.post(`/api/w/${slug}/projects`, { name, key });
    expect(res.status).toBe(201);
    return ((await res.json()) as ProjectResponse).project;
  }

  const id = (email: string) => ids.get(email) ?? 'missing';
  const errorOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error;
  const taskOf = async (res: Response) => ((await res.json()) as TaskResponse).task;
  const tasksUrl = (project: Project = web, slug = 'acme') =>
    `/api/w/${slug}/projects/${project.id}/tasks`;
  const col = (project: Project, name: string) => {
    const column = project.columns.find((c) => c.name === name);
    if (!column) throw new Error(`no column ${name}`);
    return column.id;
  };

  async function add(
    title: string,
    extra: Record<string, unknown> = {},
    as = owner,
    project = web,
  ) {
    const res = await as.post(tasksUrl(project), { title, ...extra });
    expect(res.status, `creating ${title}`).toBe(201);
    return taskOf(res);
  }
  const list = async (query = '', as = owner, project = web) =>
    (await (await as.get(`${tasksUrl(project)}${query}`)).json()) as TaskListResponse;
  const reload = async (task: Task, as = owner, project = web) =>
    taskOf(await as.get(`${tasksUrl(project)}/${task.id}`));
  /** Titles of a column, top to bottom, as the board would show them. */
  const columnTitles = async (columnId: string, project = web) =>
    (await list(`?columnId=${columnId}&limit=200`, owner, project)).tasks
      .sort((a, b) => a.position - b.position || a.number - b.number)
      .map((t) => t.title);
  const move = (task: Task, body: Record<string, unknown>, as = owner, project = web) =>
    as.post(`${tasksUrl(project)}/${task.id}/move`, body);

  describe('creating', () => {
    it('creates a task in the first column with a number and a reference', async () => {
      const res = await owner.post(tasksUrl(), { title: '  Fix login  ' });
      const task = await taskOf(res);

      expect(res.status).toBe(201);
      expect(task).toMatchObject({
        projectId: web.id,
        number: 1,
        ref: 'WEB-1',
        title: 'Fix login', // trimmed
        description: '',
        columnId: col(web, 'To do'),
        assigneeId: null,
        priority: 'none',
        dueDate: null,
        labelIds: [],
      });
      expect(task.createdBy).toBe(id('owner@example.com'));
      expect(Object.keys(task).sort()).toEqual([
        'assigneeId',
        'columnId',
        'createdAt',
        'createdBy',
        'description',
        'dueDate',
        'id',
        'labelIds',
        'number',
        'position',
        'priority',
        'projectId',
        'ref',
        'title',
        'updatedAt',
      ]);
    });

    it('numbers tasks 1, 2, 3 within a project, separately per project, never reusing a number', async () => {
      const first = await add('one');
      const second = await add('two');
      const other = await add('other project', {}, owner, api);

      expect([first.ref, second.ref, other.ref]).toEqual(['WEB-1', 'WEB-2', 'API-1']);

      await owner.delete(`${tasksUrl()}/${second.id}`);
      expect((await add('three')).ref).toBe('WEB-3'); // 2 is not handed out again
    });

    it('never gives two simultaneous tasks the same number', async () => {
      const created = await Promise.all(
        Array.from({ length: 12 }, (_, i) => owner.post(tasksUrl(), { title: `Task ${i}` })),
      );
      expect(created.every((res) => res.status === 201)).toBe(true);

      const numbers = (await Promise.all(created.map(taskOf)))
        .map((t) => t.number)
        .sort((a, b) => a - b);
      expect(numbers).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    });

    it('puts new tasks at the bottom of their column', async () => {
      const a = await add('A');
      const b = await add('B');
      const c = await add('C', { columnId: col(web, 'Done') });

      expect(b.position).toBeGreaterThan(a.position);
      expect(await columnTitles(col(web, 'To do'))).toEqual(['A', 'B']);
      expect(await columnTitles(col(web, 'Done'))).toEqual(['C']);
      expect(c.columnId).toBe(col(web, 'Done'));
    });

    it('accepts an assignee, a priority, a due date and a description', async () => {
      const task = await add('Ship it', {
        assigneeId: id('member@example.com'),
        priority: 'urgent',
        dueDate: '2026-03-01',
        description: 'Before the demo',
      });

      expect(task).toMatchObject({
        assigneeId: id('member@example.com'),
        priority: 'urgent',
        dueDate: '2026-03-01',
        description: 'Before the demo',
      });
    });

    it.each([
      ['no title', {}],
      ['an empty title', { title: '   ' }],
      ['a title that is too long', { title: 'x'.repeat(201) }],
      ['a description that is too long', { title: 'T', description: 'x'.repeat(10_001) }],
      ['an unknown priority', { title: 'T', priority: 'asap' }],
      ['a due date in the wrong format', { title: 'T', dueDate: '01/03/2026' }],
      ['a due date that does not exist', { title: 'T', dueDate: '2026-02-30' }],
      ['a column from another project', { title: 'T', columnId: 'API-COLUMN' }],
      ['an unknown column', { title: 'T', columnId: '64b7f0c2a1b2c3d4e5f60718' }],
      ['an assignee who is not a member', { title: 'T', assigneeId: '64b7f0c2a1b2c3d4e5f60718' }],
      ['an assignee that is not even an id', { title: 'T', assigneeId: 'not-an-id' }],
    ])('rejects %s', async (_label, body) => {
      const payload = { ...body } as Record<string, unknown>;
      if (payload.columnId === 'API-COLUMN') payload.columnId = col(api, 'To do');

      const res = await owner.post(tasksUrl(), payload);

      expect(res.status).toBe(400);
      expect(await list()).toMatchObject({ tasks: [] });
    });

    it('lets owners, admins and members create, and refuses viewers', async () => {
      expect((await people.admin.post(tasksUrl(), { title: 'A' })).status).toBe(201);
      expect((await people.member.post(tasksUrl(), { title: 'M' })).status).toBe(201);
      expect((await owner.post(tasksUrl(), { title: 'O' })).status).toBe(201);
      expect((await people.viewer.post(tasksUrl(), { title: 'V' })).status).toBe(403);
      expect((await list()).tasks).toHaveLength(3);
    });

    it('ignores anything the client says about numbers, positions, creator or workspace', async () => {
      const task = await taskOf(
        await people.member.post(tasksUrl(), {
          title: 'Sneaky',
          number: 99,
          position: -5,
          createdBy: id('owner@example.com'),
          projectId: api.id,
          tenantId: 'other',
          ref: 'HACK-1',
        }),
      );

      expect(task).toMatchObject({ number: 1, projectId: web.id, ref: 'WEB-1' });
      expect(task.createdBy).toBe(id('member@example.com'));
      expect(task.position).toBe(1000);
    });

    it('answers 409 for an archived project and 404 for an unknown one', async () => {
      await owner.post(`/api/w/acme/projects/${api.id}/archive`);
      const archived = await owner.post(tasksUrl(api), { title: 'T' });
      expect(archived.status).toBe(409);
      expect((await errorOf(archived)).message).toMatch(/archived/i);

      expect(
        (await owner.post('/api/w/acme/projects/64b7f0c2a1b2c3d4e5f60718/tasks', { title: 'T' }))
          .status,
      ).toBe(404);
      expect(
        (await owner.post('/api/w/acme/projects/not-an-id/tasks', { title: 'T' })).status,
      ).toBe(404);
    });
  });

  describe('reading', () => {
    it('lets every role list and open tasks', async () => {
      const task = await add('Visible');

      for (const client of [owner, ...Object.values(people)]) {
        expect((await list('', client)).tasks.map((t) => t.id)).toEqual([task.id]);
        expect((await reload(task, client)).id).toBe(task.id);
      }
    });

    it('opens a task only through its own project, and answers 404 otherwise', async () => {
      const task = await add('Mine');

      expect((await owner.get(`${tasksUrl(api)}/${task.id}`)).status).toBe(404);
      expect((await owner.get(`${tasksUrl()}/64b7f0c2a1b2c3d4e5f60718`)).status).toBe(404);
      expect((await owner.get(`${tasksUrl()}/not-an-id`)).status).toBe(404);
    });

    it('pages through tasks in number order', async () => {
      for (let i = 1; i <= 5; i++) await add(`T${i}`);

      const first = await list('?limit=2');
      expect(first.tasks.map((t) => t.title)).toEqual(['T1', 'T2']);
      expect(first.nextCursor).toBe(2);

      const second = await list(`?limit=2&after=${first.nextCursor}`);
      expect(second.tasks.map((t) => t.title)).toEqual(['T3', 'T4']);

      const last = await list(`?limit=2&after=${second.nextCursor}`);
      expect(last.tasks.map((t) => t.title)).toEqual(['T5']);
      expect(last.nextCursor).toBeNull();

      expect((await list('?limit=5')).nextCursor).toBeNull(); // exactly one full page: nothing after it
    });

    it.each([
      'limit=0',
      'limit=201',
      'limit=abc',
      'after=-1',
      'priority=asap',
      'dueBefore=tomorrow',
    ])('rejects the query %s', async (query) => {
      expect((await owner.get(`${tasksUrl()}?${query}`)).status).toBe(400);
    });

    it('filters by column, assignee, priority and due date', async () => {
      const member = id('member@example.com');
      await add('A', { assigneeId: member, priority: 'high', dueDate: '2026-03-01' });
      await add('B', { columnId: col(web, 'Done'), priority: 'low', dueDate: '2026-04-01' });
      await add('C', { priority: 'high' });
      await add('D', { assigneeId: id('owner@example.com'), dueDate: '2026-03-01' });
      const titles = async (query: string, as = owner) =>
        (await list(query, as)).tasks.map((t) => t.title);

      expect(await titles(`?columnId=${col(web, 'Done')}`)).toEqual(['B']);
      expect(await titles(`?assignee=${member}`)).toEqual(['A']);
      expect(await titles('?assignee=none')).toEqual(['B', 'C']);
      expect(await titles('?assignee=me')).toEqual(['D']);
      expect(await titles('?assignee=me', people.member)).toEqual(['A']);
      expect(await titles('?priority=high')).toEqual(['A', 'C']);
      expect(await titles('?dueBefore=2026-03-01')).toEqual(['A', 'D']);
      expect(await titles(`?priority=high&assignee=none`)).toEqual(['C']);
    });
  });

  describe('editing', () => {
    it('changes only the fields sent', async () => {
      const task = await add('Old', {
        priority: 'low',
        dueDate: '2026-03-01',
        assigneeId: id('member@example.com'),
      });

      const res = await people.member.patch(`${tasksUrl()}/${task.id}`, {
        title: 'New',
        priority: 'urgent',
      });
      const changed = await taskOf(res);

      expect(res.status).toBe(200);
      expect(changed).toMatchObject({
        title: 'New',
        priority: 'urgent',
        dueDate: '2026-03-01',
        assigneeId: id('member@example.com'),
        number: task.number,
        columnId: task.columnId,
        position: task.position,
      });
    });

    it('clears the assignee and the due date with null', async () => {
      const task = await add('T', { assigneeId: id('member@example.com'), dueDate: '2026-03-01' });

      const changed = await taskOf(
        await owner.patch(`${tasksUrl()}/${task.id}`, { assigneeId: null, dueDate: null }),
      );

      expect(changed).toMatchObject({ assigneeId: null, dueDate: null });
    });

    it('cannot move a task, renumber it or change its creator through a plain edit', async () => {
      const task = await add('T');
      await owner.patch(`${tasksUrl()}/${task.id}`, {
        title: 'Edited',
        columnId: col(web, 'Done'),
        position: 1,
        number: 50,
        createdBy: id('member@example.com'),
      });

      expect(await reload(task)).toMatchObject({
        title: 'Edited',
        columnId: task.columnId,
        position: task.position,
        number: 1,
        createdBy: task.createdBy,
      });
    });

    it('rejects an empty or invalid edit, and an assignee who is not a member', async () => {
      const task = await add('T');
      const edit = (body: Record<string, unknown>) => owner.patch(`${tasksUrl()}/${task.id}`, body);

      expect((await edit({})).status).toBe(400);
      expect((await edit({ title: ' ' })).status).toBe(400);
      expect((await edit({ priority: 'asap' })).status).toBe(400);
      expect((await edit({ dueDate: '2026-13-01' })).status).toBe(400);
      expect((await edit({ assigneeId: '64b7f0c2a1b2c3d4e5f60718' })).status).toBe(400);
      expect((await edit({ assigneeId: 'not-an-id' })).status).toBe(400);
      expect(await reload(task)).toMatchObject({ title: 'T', assigneeId: null });
    });

    it('still lets a task be edited after its assignee left the workspace', async () => {
      const task = await add('T', { assigneeId: id('member@example.com') });
      await owner.delete(`/api/w/acme/members/${id('member@example.com')}`);

      // An edit form sends the whole task back, assignee included
      const res = await owner.patch(`${tasksUrl()}/${task.id}`, {
        title: 'Still editable',
        assigneeId: id('member@example.com'),
      });

      expect(res.status).toBe(200);
      expect((await taskOf(res)).assigneeId).toBe(id('member@example.com')); // kept, shown as a former member
    });

    it('refuses viewers, and answers 404 for unknown tasks and for other projects', async () => {
      const task = await add('T');

      expect((await people.viewer.patch(`${tasksUrl()}/${task.id}`, { title: 'No' })).status).toBe(
        403,
      );
      expect(
        (await owner.patch(`${tasksUrl()}/64b7f0c2a1b2c3d4e5f60718`, { title: 'X' })).status,
      ).toBe(404);
      expect((await owner.patch(`${tasksUrl(api)}/${task.id}`, { title: 'X' })).status).toBe(404);
      expect((await reload(task)).title).toBe('T');
    });

    it('is read-only once the project is archived', async () => {
      const task = await add('T');
      await owner.post(`/api/w/acme/projects/${web.id}/archive`);

      expect((await owner.patch(`${tasksUrl()}/${task.id}`, { title: 'X' })).status).toBe(409);
      expect((await move(task, { columnId: col(web, 'Done') })).status).toBe(409);
      expect((await owner.delete(`${tasksUrl()}/${task.id}`)).status).toBe(409);
      expect((await reload(task)).title).toBe('T'); // still readable, unchanged
    });
  });

  describe('moving', () => {
    async function board() {
      const a = await add('A');
      const b = await add('B');
      const c = await add('C');
      return { a, b, c };
    }
    const todo = () => col(web, 'To do');

    it('moves a task to the bottom of another column', async () => {
      const { a } = await board();
      const res = await move(a, { columnId: col(web, 'Done') });

      expect(res.status).toBe(200);
      expect((await taskOf(res)).columnId).toBe(col(web, 'Done'));
      expect(await columnTitles(col(web, 'Done'))).toEqual(['A']);
      expect(await columnTitles(todo())).toEqual(['B', 'C']);
    });

    it('moves a task below a named neighbour, above one, or between two', async () => {
      const { a, b, c } = await board();

      await move(c, { columnId: todo(), afterTaskId: a.id });
      expect(await columnTitles(todo())).toEqual(['A', 'C', 'B']);

      await move(b, { columnId: todo(), beforeTaskId: a.id });
      expect(await columnTitles(todo())).toEqual(['B', 'A', 'C']);

      await move(a, { columnId: todo(), afterTaskId: c.id });
      expect(await columnTitles(todo())).toEqual(['B', 'C', 'A']);

      await move(a, { columnId: todo(), afterTaskId: b.id, beforeTaskId: c.id });
      expect(await columnTitles(todo())).toEqual(['B', 'A', 'C']);
    });

    it('places a task between tasks of another column', async () => {
      const { a, b, c } = await board();
      const x = await add('X', { columnId: col(web, 'Done') });
      const y = await add('Y', { columnId: col(web, 'Done') });

      await move(b, { columnId: col(web, 'Done'), afterTaskId: x.id, beforeTaskId: y.id });
      await move(a, { columnId: col(web, 'Done'), beforeTaskId: x.id });

      expect(await columnTitles(col(web, 'Done'))).toEqual(['A', 'X', 'B', 'Y']);
      expect(await columnTitles(todo())).toEqual(['C']);
      expect(c.title).toBe('C');
    });

    it('keeps the task number and everything else when moving', async () => {
      const { a } = await board();
      const moved = await taskOf(await move(a, { columnId: col(web, 'Done') }));

      expect(moved).toMatchObject({ number: a.number, ref: a.ref, title: a.title, id: a.id });
    });

    it('stays in order after hundreds of drops into the same spot', async () => {
      const { a } = await board(); // A B C
      const expected = ['A'];
      // Each new task is created at the bottom, then dragged to right below A
      for (let i = 1; i <= 40; i++) {
        const task = await add(`N${i}`);
        await move(task, { columnId: todo(), afterTaskId: a.id });
        expected.splice(1, 0, `N${i}`);
      }

      const titles = await columnTitles(todo());
      expect(titles).toEqual([...expected, 'B', 'C']);
      const positions = (await list(`?columnId=${todo()}&limit=200`)).tasks.map((t) => t.position);
      expect(new Set(positions).size).toBe(positions.length); // no two tasks share a position
    });

    it('lets owners, admins and members move tasks, and refuses viewers', async () => {
      const { a } = await board();
      const done = { columnId: col(web, 'Done') };

      expect((await move(a, done, people.viewer)).status).toBe(403);
      expect((await move(a, done, people.member)).status).toBe(200);
      expect((await move(a, { columnId: todo() }, people.admin)).status).toBe(200);
      expect((await move(a, done, owner)).status).toBe(200);
    });

    it('refuses a column that is not on this board', async () => {
      const { a } = await board();

      expect((await move(a, { columnId: col(api, 'Done') })).status).toBe(400);
      expect((await move(a, { columnId: '64b7f0c2a1b2c3d4e5f60718' })).status).toBe(400);
      expect((await move(a, { columnId: 'not-an-id' })).status).toBe(400);
      expect((await move(a, {})).status).toBe(400);
      expect((await reload(a)).columnId).toBe(todo());
    });

    it('refuses a neighbour that is gone, in another column, or the task itself', async () => {
      const { a, b } = await board();
      const elsewhere = await add('Elsewhere', { columnId: col(web, 'Done') });
      const foreign = await add('Foreign', {}, owner, api);

      const gone = await move(a, { columnId: todo(), afterTaskId: '64b7f0c2a1b2c3d4e5f60718' });
      expect(gone.status).toBe(409);
      expect((await move(a, { columnId: todo(), afterTaskId: elsewhere.id })).status).toBe(409);
      expect((await move(a, { columnId: todo(), beforeTaskId: foreign.id })).status).toBe(409);
      expect((await move(a, { columnId: todo(), afterTaskId: a.id })).status).toBe(400);
      expect(
        (await move(a, { columnId: todo(), beforeTaskId: b.id, afterTaskId: b.id })).status,
      ).toBe(409);
      expect(await columnTitles(todo())).toEqual(['A', 'B', 'C']);
    });

    it('answers 404 for an unknown task and for a task of another project', async () => {
      const { a } = await board();

      expect(
        (await owner.post(`${tasksUrl()}/64b7f0c2a1b2c3d4e5f60718/move`, { columnId: todo() }))
          .status,
      ).toBe(404);
      expect(
        (await owner.post(`${tasksUrl(api)}/${a.id}/move`, { columnId: col(api, 'Done') })).status,
      ).toBe(404);
    });
  });

  describe('deleting', () => {
    it('lets owners and admins delete any task', async () => {
      const byMember = await add('By member', {}, people.member);
      const byOwner = await add('By owner');

      expect((await people.admin.delete(`${tasksUrl()}/${byMember.id}`)).status).toBe(204);
      expect((await owner.delete(`${tasksUrl()}/${byOwner.id}`)).status).toBe(204);
      expect((await list()).tasks).toEqual([]);
    });

    it('lets a member delete only the tasks they created', async () => {
      const mine = await add('Mine', {}, people.member);
      const theirs = await add('Theirs', {}, people.admin);

      expect((await people.member.delete(`${tasksUrl()}/${theirs.id}`)).status).toBe(403);
      expect((await people.member.delete(`${tasksUrl()}/${mine.id}`)).status).toBe(204);
      expect((await list()).tasks.map((t) => t.title)).toEqual(['Theirs']);
    });

    it('never lets a viewer delete, even a task that was theirs before they were demoted', async () => {
      const task = await add('Was mine', {}, people.member);
      await owner.patch(`/api/w/acme/members/${id('member@example.com')}`, { role: 'viewer' });

      expect((await people.member.delete(`${tasksUrl()}/${task.id}`)).status).toBe(403);
      expect((await people.viewer.delete(`${tasksUrl()}/${task.id}`)).status).toBe(403);
      expect((await list()).tasks).toHaveLength(1);
    });

    it('answers 404 once it is gone, and for unknown or foreign tasks', async () => {
      const task = await add('T');

      expect((await owner.delete(`${tasksUrl()}/${task.id}`)).status).toBe(204);
      expect((await owner.delete(`${tasksUrl()}/${task.id}`)).status).toBe(404);
      expect((await owner.get(`${tasksUrl()}/${task.id}`)).status).toBe(404);
      expect((await owner.delete(`${tasksUrl()}/not-an-id`)).status).toBe(404);
    });
  });

  describe('columns that hold tasks', () => {
    it('refuses to remove a column with tasks, and allows it once they are gone', async () => {
      const task = await add('In progress item', { columnId: col(web, 'In progress') });
      const url = `/api/w/acme/projects/${web.id}/columns/${col(web, 'In progress')}`;

      const blocked = await owner.delete(url);
      expect(blocked.status).toBe(409);
      expect((await errorOf(blocked)).message).toMatch(/1 task/);
      expect(
        ((await (await owner.get(`/api/w/acme/projects/${web.id}`)).json()) as ProjectResponse)
          .project.columns,
      ).toHaveLength(3);

      await move(task, { columnId: col(web, 'Done') });
      expect((await owner.delete(url)).status).toBe(200);
      expect((await reload(task)).columnId).toBe(col(web, 'Done')); // the task is safe
    });

    it('counts tasks in the message', async () => {
      await add('One', { columnId: col(web, 'Done') });
      await add('Two', { columnId: col(web, 'Done') });

      const res = await owner.delete(`/api/w/acme/projects/${web.id}/columns/${col(web, 'Done')}`);

      expect((await errorOf(res)).message).toMatch(/2 tasks/);
    });
  });

  describe('other workspaces', () => {
    it("never shows or touches another workspace's tasks, whatever the route", async () => {
      const task = await add('Secret');
      const stranger = await userWith('stranger@example.com');
      await stranger.post('/api/workspaces', { name: 'Elsewhere' });
      const theirs = await createProject('WEB', 'Their site', 'elsewhere', stranger); // same key on purpose
      const url = tasksUrl(web, 'elsewhere'); // OUR project id, THEIR workspace
      const own = tasksUrl(theirs, 'elsewhere');

      const attempts = [
        stranger.get(url),
        stranger.post(url, { title: 'Injected' }),
        stranger.get(`${url}/${task.id}`),
        stranger.patch(`${url}/${task.id}`, { title: 'Hijacked' }),
        stranger.post(`${url}/${task.id}/move`, { columnId: col(theirs, 'Done') }),
        stranger.delete(`${url}/${task.id}`),
        // Their own project, but our task id
        stranger.get(`${own}/${task.id}`),
        stranger.patch(`${own}/${task.id}`, { title: 'Hijacked' }),
        stranger.delete(`${own}/${task.id}`),
      ];
      for (const res of await Promise.all(attempts)) expect(res.status).toBe(404);

      expect(await reload(task)).toEqual(task);
      expect((await list()).tasks).toHaveLength(1);
      expect(await stranger.get(own).then((r) => r.json())).toMatchObject({ tasks: [] });
    });

    it('answers 404 (not 403) to someone outside the workspace', async () => {
      const task = await add('T');
      const outsider = await userWith('outsider@example.com');

      expect((await outsider.get(tasksUrl())).status).toBe(404);
      expect((await outsider.get(`${tasksUrl()}/${task.id}`)).status).toBe(404);
      expect((await outsider.post(tasksUrl(), { title: 'X' })).status).toBe(404);
    });

    it('does not accept an assignee from another workspace', async () => {
      const stranger = await userWith('stranger@example.com');
      await stranger.post('/api/workspaces', { name: 'Elsewhere' });

      const res = await owner.post(tasksUrl(), {
        title: 'T',
        assigneeId: id('stranger@example.com'),
      });

      expect(res.status).toBe(400);
    });
  });
});
