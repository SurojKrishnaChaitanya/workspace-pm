import type { Comment, Label, Member, Project, Role, Task } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource } from '../test/fake-event-source';
import { aUser, failure, installFakeApi, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const acme = { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' as const };
const columns = [
  { id: 'todo', name: 'To do' },
  { id: 'done', name: 'Done' },
];
const project: Project = {
  id: 'p1',
  key: 'WEB',
  name: 'Website',
  description: '',
  columns,
  archivedAt: null,
  createdBy: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
};
const task = (overrides: Partial<Task> = {}): Task => ({
  id: 't1',
  columnId: 'todo',
  position: 1000,
  projectId: 'p1',
  number: 1,
  ref: 'WEB-1',
  title: 'Fix login',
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
const member = (userId: string, name: string, role: Role = 'member'): Member => ({
  userId,
  name,
  email: `${name.toLowerCase()}@example.com`,
  role,
  joinedAt: '2026-01-01T00:00:00Z',
});
const comment = (id: string, body: string): Comment => ({
  id,
  taskId: 't1',
  authorId: 'user-2',
  body,
  editedAt: null,
  createdAt: '2026-02-01T10:00:00Z',
});
const bug: Label = { id: 'l1', name: 'Bug', color: '#b42318', createdAt: '2026-01-01T00:00:00Z' };

const TASKS = '/api/w/acme/projects/p1/tasks?limit=200';
const COMMENTS = '/api/w/acme/projects/p1/tasks/t1/comments?limit=50&offset=0';

/** The server tells this page that something changed */
const announce = (data: unknown) => FakeEventSource.last.emit('changed', data);

describe('live updates in the pages', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
    FakeEventSource.install();
    api.loggedInAs(aUser());
    api.on('GET', '/api/w/acme', ok({ workspace: acme, role: 'member' }));
    api.on('GET', '/api/w/acme/projects', ok({ projects: [project] }));
    api.on('GET', '/api/w/acme/projects/p1', ok({ project }));
    api.on('GET', TASKS, ok({ tasks: [task()], nextCursor: null }));
    api.on('GET', '/api/w/acme/labels', ok({ labels: [bug] }));
    api.on(
      'GET',
      '/api/w/acme/members',
      ok({ members: [member('user-1', 'Asha', 'owner'), member('user-2', 'Ben')] }),
    );
    api.on('GET', COMMENTS, ok({ comments: [], total: 0 }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('the board', () => {
    it('opens one live connection for the workspace', async () => {
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });
      expect(FakeEventSource.urls).toEqual(['/api/w/acme/events']);
    });

    it('shows a task someone else added, and a title someone else changed, without a reload', async () => {
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });

      api.on(
        'GET',
        TASKS,
        ok({
          tasks: [
            task({ title: 'Fix the login page' }),
            task({ id: 't2', number: 2, ref: 'WEB-2', title: 'Write docs', columnId: 'done' }),
          ],
          nextCursor: null,
        }),
      );
      announce({ resource: 'tasks', projectId: 'p1' });

      expect(await screen.findByRole('link', { name: 'Write docs' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Fix the login page' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Fix login' })).not.toBeInTheDocument();
      // It landed in the right column
      expect(
        within(screen.getByRole('region', { name: 'Done' })).getByRole('link', {
          name: 'Write docs',
        }),
      ).toBeInTheDocument();
    });

    it('removes a task someone else deleted', async () => {
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });
      api.on('GET', TASKS, ok({ tasks: [], nextCursor: null }));
      announce({ resource: 'tasks', projectId: 'p1', taskId: 't1' });
      await waitFor(() =>
        expect(screen.queryByRole('link', { name: 'Fix login' })).not.toBeInTheDocument(),
      );
    });

    it('does not reload for changes to another project, and reloads once for a burst of changes', async () => {
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });
      expect(api.callsTo('GET', TASKS)).toHaveLength(1);

      announce({ resource: 'tasks', projectId: 'some-other-project' });
      announce({ resource: 'comments', projectId: 'p1', taskId: 't1' });
      await new Promise((r) => setTimeout(r, 400));
      expect(api.callsTo('GET', TASKS)).toHaveLength(1);

      announce({ resource: 'tasks', projectId: 'p1' });
      announce({ resource: 'tasks', projectId: 'p1' });
      announce({ resource: 'labels' });
      await waitFor(() => expect(api.callsTo('GET', TASKS)).toHaveLength(2));
      await new Promise((r) => setTimeout(r, 400));
      expect(api.callsTo('GET', TASKS)).toHaveLength(2);
    });

    it('waits for a burst of changes to finish, then reloads once', async () => {
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });
      for (let i = 0; i < 3; i += 1) {
        announce({ resource: 'tasks', projectId: 'p1' });
        await new Promise((r) => setTimeout(r, 100)); // closer together than the delay
      }
      await new Promise((r) => setTimeout(r, 500));
      expect(api.callsTo('GET', TASKS)).toHaveLength(2);
    });

    it('refreshes everything when the connection comes back after a gap', async () => {
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });
      FakeEventSource.last.emit('ready'); // the first connection: nothing to catch up on
      await new Promise((r) => setTimeout(r, 300));
      expect(api.callsTo('GET', TASKS)).toHaveLength(1);

      FakeEventSource.last.emit('bye', { reason: 'no longer allowed' });
      await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
      FakeEventSource.last.emit('ready');
      await waitFor(() => expect(api.callsTo('GET', TASKS)).toHaveLength(2));
    });

    it('keeps the board that is shown when a live refresh fails', async () => {
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });
      api.on('GET', TASKS, failure(500, 'INTERNAL_ERROR', 'Server trouble'));
      announce({ resource: 'tasks', projectId: 'p1' });
      await waitFor(() => expect(api.callsTo('GET', TASKS)).toHaveLength(2));
      await new Promise((r) => setTimeout(r, 100));
      expect(screen.getByRole('link', { name: 'Fix login' })).toBeInTheDocument();
      expect(screen.queryByText('Server trouble')).not.toBeInTheDocument();
    });

    it('does not put a card back while a move made here is still being saved', async () => {
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });

      // The server is slow to answer the move
      let finish: () => void = () => undefined;
      const moved = task({ columnId: 'done' });
      api.on(
        'POST',
        '/api/w/acme/projects/p1/tasks/t1/move',
        () =>
          new Promise((resolve) => {
            finish = () => resolve(ok({ task: moved }));
          }),
      );
      await user.selectOptions(screen.getByLabelText(/Move WEB-1/i), 'Done');
      await waitFor(() =>
        expect(
          within(screen.getByRole('region', { name: 'Done' })).getByRole('link', {
            name: 'Fix login',
          }),
        ).toBeInTheDocument(),
      );

      // Meanwhile someone else's change arrives, with the data from BEFORE the move
      announce({ resource: 'tasks', projectId: 'p1' });
      await waitFor(() => expect(api.callsTo('GET', TASKS)).toHaveLength(2));
      await new Promise((r) => setTimeout(r, 100));
      expect(
        within(screen.getByRole('region', { name: 'Done' })).getByRole('link', {
          name: 'Fix login',
        }),
      ).toBeInTheDocument();

      finish();
      await new Promise((r) => setTimeout(r, 100));
      expect(
        within(screen.getByRole('region', { name: 'Done' })).getByRole('link', {
          name: 'Fix login',
        }),
      ).toBeInTheDocument();
    });
  });

  describe('comments', () => {
    it('shows a comment someone else wrote, and only reloads for this task', async () => {
      renderApp('/w/acme/projects/p1/tasks/t1');
      await screen.findByRole('dialog', { name: 'Task WEB-1' });
      await screen.findByText('No comments yet.');

      api.on('GET', COMMENTS, ok({ comments: [comment('c1', 'Looks good to me')], total: 1 }));
      announce({ resource: 'comments', projectId: 'p1', taskId: 'another-task' });
      await new Promise((r) => setTimeout(r, 400));
      expect(api.callsTo('GET', COMMENTS)).toHaveLength(1);

      announce({ resource: 'comments', projectId: 'p1', taskId: 't1' });
      expect(await screen.findByText('Looks good to me')).toBeInTheDocument();
    });

    it('keeps a half-written comment when comments refresh', async () => {
      const user = userEvent.setup();
      renderApp('/w/acme/projects/p1/tasks/t1');
      await screen.findByText('No comments yet.');
      await user.type(screen.getByLabelText('Add a comment'), 'My draft');

      api.on('GET', COMMENTS, ok({ comments: [comment('c1', 'Someone replied')], total: 1 }));
      announce({ resource: 'comments', projectId: 'p1', taskId: 't1' });
      expect(await screen.findByText('Someone replied')).toBeInTheDocument();
      expect(screen.getByLabelText('Add a comment')).toHaveValue('My draft');
    });
  });

  describe('the workspace page and the team settings', () => {
    it('shows a project someone else created', async () => {
      renderApp('/w/acme');
      await screen.findByRole('link', { name: /Website/ });
      api.on(
        'GET',
        '/api/w/acme/projects',
        ok({ projects: [project, { ...project, id: 'p2', key: 'APP', name: 'Mobile app' }] }),
      );
      announce({ resource: 'projects' });
      expect(await screen.findByRole('link', { name: /Mobile app/ })).toBeInTheDocument();
    });

    it('shows the new name when the workspace is renamed elsewhere', async () => {
      renderApp('/w/acme');
      await screen.findByRole('heading', { name: 'Acme' });
      api.on(
        'GET',
        '/api/w/acme',
        ok({ workspace: { ...acme, name: 'Acme Inc' }, role: 'member' }),
      );
      announce({ resource: 'workspace' });
      expect(await screen.findByRole('heading', { name: 'Acme Inc' })).toBeInTheDocument();
    });

    it('shows a new member in the team list', async () => {
      renderApp('/w/acme/settings');
      await screen.findByText('Ben');
      api.on(
        'GET',
        '/api/w/acme/members',
        ok({
          members: [
            member('user-1', 'Asha', 'owner'),
            member('user-2', 'Ben'),
            member('user-3', 'Cara'),
          ],
        }),
      );
      api.on('GET', '/api/w/acme/invitations', ok({ invitations: [] }));
      announce({ resource: 'members' });
      expect(await screen.findByText('Cara')).toBeInTheDocument();
    });
  });

  describe('being removed', () => {
    it('takes the person out of the workspace at once, and tells them why', async () => {
      renderApp('/w/acme/projects/p1');
      await screen.findByRole('link', { name: 'Fix login' });

      // The server ends the stream; coming back, the workspace is no longer theirs
      api.on('GET', '/api/w/acme', failure(404, 'NOT_FOUND', 'Workspace not found'));
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
      FakeEventSource.last.emit('bye', { reason: 'removed' });

      expect(await screen.findByRole('heading', { name: 'Your workspaces' })).toBeInTheDocument();
      expect(screen.getByText('You are no longer a member of that workspace.')).toBeInTheDocument();
    });
  });

  it('works as before in a browser without live updates', async () => {
    vi.unstubAllGlobals();
    api = installFakeApi();
    api.loggedInAs(aUser());
    api.on('GET', '/api/w/acme', ok({ workspace: acme, role: 'member' }));
    api.on('GET', '/api/w/acme/projects', ok({ projects: [project] }));
    renderApp('/w/acme');
    expect(await screen.findByRole('link', { name: /Website/ })).toBeInTheDocument();
  });
});
