import type { Label, Member, Project, Role, Task } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aUser, created, failure, installFakeApi, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const acme = { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' as const };
const columns = [
  { id: 'todo', name: 'To do' },
  { id: 'doing', name: 'In progress' },
  { id: 'done', name: 'Done' },
];
const project = (overrides: Partial<Project> = {}): Project => ({
  id: 'p1',
  key: 'WEB',
  name: 'Website',
  description: '',
  columns,
  archivedAt: null,
  createdBy: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides,
});
const task = (
  id: string,
  columnId: string,
  position: number,
  overrides: Partial<Task> = {},
): Task => ({
  id,
  columnId,
  position,
  projectId: 'p1',
  number: Number(id.replace(/\D/g, '')) || 1,
  ref: `WEB-${id.replace(/\D/g, '') || 1}`,
  title: `Task ${id}`,
  description: '',
  assigneeId: null,
  priority: 'none',
  dueDate: null,
  labelIds: [],
  createdBy: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});
const bug: Label = { id: 'l1', name: 'Bug', color: '#b42318', createdAt: '2026-01-01T00:00:00Z' };
const asha: Member = {
  userId: 'user-2',
  name: 'Asha',
  email: 'asha@example.com',
  role: 'member',
  joinedAt: '2026-01-01T00:00:00Z',
};
const lane = (name: string) => within(screen.getByRole('region', { name }));

describe('projects and the board', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
    api.loggedInAs(aUser());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubBoard({ role = 'owner' as Role, proj = project(), tasks = [] as Task[] } = {}) {
    api.on('GET', '/api/w/acme', ok({ workspace: acme, role }));
    api.on('GET', '/api/w/acme/projects/p1', ok({ project: proj }));
    api.on('GET', '/api/w/acme/projects/p1/tasks?limit=200', ok({ tasks, nextCursor: null }));
    api.on('GET', '/api/w/acme/labels', ok({ labels: [bug] }));
    api.on('GET', '/api/w/acme/members', ok({ members: [asha] }));
  }

  describe('the projects list', () => {
    function stubWorkspace(role: Role, projects: Project[]) {
      api.on('GET', '/api/w/acme', ok({ workspace: acme, role }));
      api.on('GET', '/api/w/acme/projects', ok({ projects }));
    }

    it('lists the projects, each linking to its board', async () => {
      stubWorkspace('member', [project(), project({ id: 'p2', key: 'API', name: 'Backend' })]);
      renderApp('/w/acme');

      const link = await screen.findByRole('link', { name: /Website/ });
      expect(link).toHaveAttribute('href', '/w/acme/projects/p1');
      expect(screen.getByRole('link', { name: /Backend/ })).toHaveAttribute(
        'href',
        '/w/acme/projects/p2',
      );
      expect(screen.getByText('WEB')).toBeInTheDocument();
    });

    it('lets owners and admins create a project, and opens its board', async () => {
      stubWorkspace('admin', []);
      api.on('POST', '/api/w/acme/projects', created({ project: project() }));
      stubBoard({ role: 'admin' });
      const user = userEvent.setup();
      renderApp('/w/acme');

      await user.type(await screen.findByLabelText('Project name'), 'Website');
      await user.type(screen.getByLabelText('Key'), 'web');
      await user.click(screen.getByRole('button', { name: 'Create project' }));

      await screen.findByRole('heading', { name: 'Website' });
      expect(api.callsTo('POST', '/api/w/acme/projects')[0]?.body).toEqual({
        name: 'Website',
        key: 'WEB',
        description: '',
      });
    });

    it.each(['owner', 'admin'] as const)(
      'points a %s to the plans when the project limit is reached',
      async (role) => {
        stubWorkspace(role, []);
        api.on(
          'POST',
          '/api/w/acme/projects',
          failure(
            402,
            'PLAN_LIMIT',
            'The Free plan allows up to 3 projects. Upgrade to Pro to add more.',
          ),
        );
        const user = userEvent.setup();
        renderApp('/w/acme');

        await user.type(await screen.findByLabelText('Project name'), 'Website');
        await user.type(screen.getByLabelText('Key'), 'web');
        await user.click(screen.getByRole('button', { name: 'Create project' }));

        expect(await screen.findByText(/Free plan allows up to 3 projects/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute(
          'href',
          '/w/acme/billing',
        );
      },
    );

    it('checks the key before calling the server', async () => {
      stubWorkspace('owner', []);
      const user = userEvent.setup();
      renderApp('/w/acme');

      await user.type(await screen.findByLabelText('Project name'), 'Website');
      await user.type(screen.getByLabelText('Key'), '1');
      await user.click(screen.getByRole('button', { name: 'Create project' }));

      expect(await screen.findByText(/Key must be 2 to 6 letters or digits/)).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/w/acme/projects')).toHaveLength(0);
    });

    it.each(['member', 'viewer'] as const)(
      'does not offer %s a way to create projects',
      async (role) => {
        stubWorkspace(role, []);
        renderApp('/w/acme');

        expect(await screen.findByText(/No projects yet/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument();
      },
    );

    it('can retry when the projects fail to load', async () => {
      api.on('GET', '/api/w/acme', ok({ workspace: acme, role: 'member' }));
      let attempt = 0;
      api.on('GET', '/api/w/acme/projects', () =>
        ++attempt === 1
          ? failure(500, 'INTERNAL_ERROR', 'Something went wrong')
          : ok({ projects: [project()] }),
      );
      const user = userEvent.setup();
      renderApp('/w/acme');

      await user.click(await screen.findByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('link', { name: /Website/ })).toBeInTheDocument();
    });
  });

  describe('the board', () => {
    it('shows every column with its tasks in order, with their details', async () => {
      stubBoard({
        tasks: [
          task('t2', 'todo', 2000, { title: 'Second' }),
          task('t1', 'todo', 1000, {
            title: 'First',
            labelIds: ['l1', 'gone'],
            priority: 'high',
            assigneeId: 'user-2',
            dueDate: '2026-12-31',
          }),
          task('t3', 'doing', 1000, { title: 'Busy' }),
        ],
      });
      renderApp('/w/acme/projects/p1');

      await screen.findByRole('heading', { name: 'Website' });
      const todo = lane('To do');
      expect(todo.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        expect.stringContaining('First'),
        expect.stringContaining('Second'),
      ]);
      expect(todo.getByText('Bug')).toBeInTheDocument();
      expect(todo.getByText('high')).toBeInTheDocument();
      expect(todo.getByText('Asha')).toBeInTheDocument();
      expect(todo.getByText('Due 2026-12-31')).toBeInTheDocument();
      expect(lane('In progress').getByText('Busy')).toBeInTheDocument();
      expect(lane('Done').queryAllByRole('listitem')).toHaveLength(0);
      expect(lane('To do').getByText('2')).toHaveClass('lane-count');
    });

    it('collects every page of tasks', async () => {
      api.on('GET', '/api/w/acme', ok({ workspace: acme, role: 'owner' }));
      api.on('GET', '/api/w/acme/projects/p1', ok({ project: project() }));
      api.on(
        'GET',
        '/api/w/acme/projects/p1/tasks?limit=200',
        ok({ tasks: [task('t1', 'todo', 1000)], nextCursor: 1 }),
      );
      api.on(
        'GET',
        '/api/w/acme/projects/p1/tasks?limit=200&after=1',
        ok({ tasks: [task('t2', 'todo', 2000)], nextCursor: null }),
      );
      api.on('GET', '/api/w/acme/labels', ok({ labels: [] }));
      api.on('GET', '/api/w/acme/members', ok({ members: [] }));
      renderApp('/w/acme/projects/p1');

      await screen.findByText('Task t2');
      expect(lane('To do').getAllByRole('listitem')).toHaveLength(2);
    });

    it.each(['viewer'] as Role[])('lets a %s look but not change anything', async (role) => {
      stubBoard({ role, tasks: [task('t1', 'todo', 1000)] });
      renderApp('/w/acme/projects/p1');

      await screen.findByText('Task t1');
      expect(screen.queryByRole('button', { name: /Drag/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Add a task to/)).not.toBeInTheDocument();
    });

    it('is read-only for everyone when the project is archived', async () => {
      stubBoard({
        proj: project({ archivedAt: '2026-02-01T00:00:00Z' }),
        tasks: [task('t1', 'todo', 1000)],
      });
      renderApp('/w/acme/projects/p1');

      expect(await screen.findByText(/This project is archived/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Drag/ })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Add a task to/)).not.toBeInTheDocument();
    });

    it('adds a task to the bottom of the column it was typed in', async () => {
      stubBoard({ tasks: [task('t1', 'doing', 1000)] });
      api.on('POST', '/api/w/acme/projects/p1/tasks', (call) =>
        created({
          task: task('t9', (call.body as { columnId: string }).columnId, 5000, {
            title: 'Write tests',
          }),
        }),
      );
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1');

      await user.type(
        await screen.findByLabelText('Add a task to In progress'),
        '  Write tests {Enter}',
      );

      await waitFor(() => expect(lane('In progress').getAllByRole('listitem')).toHaveLength(2));
      expect(lane('In progress').getAllByRole('listitem')[1]).toHaveTextContent('Write tests');
      expect(api.callsTo('POST', '/api/w/acme/projects/p1/tasks')[0]?.body).toEqual({
        title: 'Write tests',
        columnId: 'doing',
      });
      // ...and the box is empty again, ready for the next one
      expect(screen.getByLabelText('Add a task to In progress')).toHaveValue('');
    });

    it('does not send an empty title', async () => {
      stubBoard();
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1');

      await user.type(await screen.findByLabelText('Add a task to To do'), '   {Enter}');

      expect(await screen.findByText('Title is required')).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/w/acme/projects/p1/tasks')).toHaveLength(0);
    });

    it('shows the server’s reason when adding fails', async () => {
      stubBoard();
      api.on(
        'POST',
        '/api/w/acme/projects/p1/tasks',
        failure(409, 'CONFLICT', 'This project is archived. Restore it to make changes'),
      );
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1');

      await user.type(await screen.findByLabelText('Add a task to To do'), 'Nope{Enter}');

      expect(await screen.findByText(/This project is archived/)).toBeInTheDocument();
      expect(lane('To do').queryAllByRole('listitem')).toHaveLength(0);
    });

    it('moves a task to the bottom of another column with the menu', async () => {
      stubBoard({
        tasks: [task('t1', 'todo', 1000), task('t2', 'doing', 1000), task('t3', 'doing', 2000)],
      });
      api.on('POST', '/api/w/acme/projects/p1/tasks/t1/move', () =>
        ok({ task: task('t1', 'doing', 3000) }),
      );
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1');

      await user.selectOptions(await screen.findByLabelText('Move WEB-1 to column'), 'doing');

      await waitFor(() => expect(lane('In progress').getAllByRole('listitem')).toHaveLength(3));
      expect(lane('In progress').getAllByRole('listitem')[2]).toHaveTextContent('Task t1');
      expect(lane('To do').queryAllByRole('listitem')).toHaveLength(0);
      expect(api.callsTo('POST', '/api/w/acme/projects/p1/tasks/t1/move')[0]?.body).toEqual({
        columnId: 'doing',
        afterTaskId: 't3',
      });
    });

    it('moves into an empty column by naming only the column', async () => {
      stubBoard({ tasks: [task('t1', 'todo', 1000)] });
      api.on(
        'POST',
        '/api/w/acme/projects/p1/tasks/t1/move',
        ok({ task: task('t1', 'done', 1000) }),
      );
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1');

      await user.selectOptions(await screen.findByLabelText('Move WEB-1 to column'), 'done');

      await waitFor(() => expect(lane('Done').getAllByRole('listitem')).toHaveLength(1));
      expect(api.callsTo('POST', '/api/w/acme/projects/p1/tasks/t1/move')[0]?.body).toEqual({
        columnId: 'done',
      });
    });

    it('puts the card back and says why when the server refuses the move', async () => {
      stubBoard({ tasks: [task('t1', 'todo', 1000)] });
      api.on(
        'POST',
        '/api/w/acme/projects/p1/tasks/t1/move',
        failure(409, 'CONFLICT', 'Reload the board and try again'),
      );
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1');

      await user.selectOptions(await screen.findByLabelText('Move WEB-1 to column'), 'doing');

      expect(await screen.findByText('Reload the board and try again')).toBeInTheDocument();
      expect(lane('To do').getAllByRole('listitem')).toHaveLength(1);
      expect(lane('In progress').queryAllByRole('listitem')).toHaveLength(0);
      expect(screen.getByLabelText('Move WEB-1 to column')).toHaveValue('todo');
    });

    it('answers "not found" without saying whether the project exists', async () => {
      api.on('GET', '/api/w/acme', ok({ workspace: acme, role: 'owner' }));
      api.on('GET', '/api/w/acme/projects/p1', failure(404, 'NOT_FOUND', 'Project not found'));
      api.on(
        'GET',
        '/api/w/acme/projects/p1/tasks?limit=200',
        failure(404, 'NOT_FOUND', 'Project not found'),
      );
      api.on('GET', '/api/w/acme/labels', ok({ labels: [] }));
      api.on('GET', '/api/w/acme/members', ok({ members: [] }));
      renderApp('/w/acme/projects/p1');

      expect(await screen.findByRole('heading', { name: 'Project not found' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to the workspace' })).toHaveAttribute(
        'href',
        '/w/acme',
      );
    });

    it('can retry when loading fails', async () => {
      let attempt = 0;
      api.on('GET', '/api/w/acme', () =>
        ++attempt === 1
          ? failure(500, 'INTERNAL_ERROR', 'Something went wrong')
          : ok({ workspace: acme, role: 'owner' }),
      );
      api.on('GET', '/api/w/acme/projects/p1', ok({ project: project() }));
      api.on('GET', '/api/w/acme/projects/p1/tasks?limit=200', ok({ tasks: [], nextCursor: null }));
      api.on('GET', '/api/w/acme/labels', ok({ labels: [] }));
      api.on('GET', '/api/w/acme/members', ok({ members: [] }));
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1');

      await user.click(await screen.findByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('heading', { name: 'Website' })).toBeInTheDocument();
    });
  });
});
