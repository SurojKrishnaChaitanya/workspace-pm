import type { Comment, Label, Member, Project, Role, Task } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aUser, created, failure, installFakeApi, noContent, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const acme = { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' as const };
const columns = [
  { id: 'todo', name: 'To do' },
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
const task = (overrides: Partial<Task> = {}): Task => ({
  id: 't1',
  columnId: 'todo',
  position: 1000,
  projectId: 'p1',
  number: 1,
  ref: 'WEB-1',
  title: 'Fix login',
  description: 'It breaks',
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
const ui: Label = { id: 'l2', name: 'UI', color: '#175cd3', createdAt: '2026-01-01T00:00:00Z' };
const member = (userId: string, name: string, role: Role = 'member'): Member => ({
  userId,
  name,
  email: `${name.toLowerCase()}@example.com`,
  role,
  joinedAt: '2026-01-01T00:00:00Z',
});
const comment = (
  id: string,
  authorId: string,
  body: string,
  editedAt: string | null = null,
): Comment => ({
  id,
  taskId: 't1',
  authorId,
  body,
  editedAt,
  createdAt: '2026-02-01T10:00:00Z',
});

const TASK_URL = '/w/acme/projects/p1/tasks/t1';
const API = '/api/w/acme/projects/p1/tasks/t1';
const panel = () => within(screen.getByRole('dialog', { name: 'Task WEB-1' }));

describe('the task detail panel', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
    api.loggedInAs(aUser()); // user-1, "Asha"
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stub({
    role = 'owner' as Role,
    proj = project(),
    tasks = [task()],
    comments = [] as Comment[],
    total,
  }: { role?: Role; proj?: Project; tasks?: Task[]; comments?: Comment[]; total?: number } = {}) {
    api.on('GET', '/api/w/acme', ok({ workspace: acme, role }));
    api.on('GET', '/api/w/acme/projects/p1', ok({ project: proj }));
    api.on('GET', '/api/w/acme/projects/p1/tasks?limit=200', ok({ tasks, nextCursor: null }));
    api.on('GET', '/api/w/acme/labels', ok({ labels: [bug, ui] }));
    api.on(
      'GET',
      '/api/w/acme/members',
      ok({
        members: [
          member('user-1', 'Asha', 'owner'),
          member('user-2', 'Ben'),
          member('user-3', 'Cara', 'admin'),
        ],
      }),
    );
    api.on(
      'GET',
      `${API}/comments?limit=50&offset=0`,
      ok({ comments, total: total ?? comments.length }),
    );
  }

  async function open() {
    renderApp(TASK_URL);
    await screen.findByRole('dialog', { name: 'Task WEB-1' });
  }

  it('opens from a card and closes back to the board', async () => {
    stub();
    const user = userEvent.setup();
    renderApp('/w/acme/projects/p1');

    await user.click(await screen.findByRole('link', { name: 'Fix login' }));

    expect(await screen.findByRole('dialog', { name: 'Task WEB-1' })).toBeInTheDocument();
    expect(panel().getByLabelText('Title')).toHaveValue('Fix login');
    expect(panel().getByLabelText('Description')).toHaveValue('It breaks');

    await user.click(screen.getByRole('link', { name: 'Close task' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Fix login' })).toBeInTheDocument();
  });

  it('says so when the task does not exist', async () => {
    stub({ tasks: [] });
    renderApp('/w/acme/projects/p1/tasks/ghost');

    expect(await screen.findByRole('dialog', { name: 'Task not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the board' })).toHaveAttribute(
      'href',
      '/w/acme/projects/p1',
    );
  });

  describe('editing', () => {
    it('sends only what changed and updates the card behind it', async () => {
      stub();
      api.on('PATCH', API, (call) => {
        const body = call.body as Partial<Task>;
        return ok({ task: task({ ...body, title: body.title?.trim() ?? 'Fix login' }) });
      });
      const user = userEvent.setup();
      await open();

      const save = await screen.findByRole('button', { name: 'Save changes' });
      expect(save).toBeDisabled();
      await user.clear(panel().getByLabelText('Title'));
      await user.type(panel().getByLabelText('Title'), '  Fix signup ');
      await user.selectOptions(panel().getByLabelText('Priority'), 'high');
      await user.selectOptions(panel().getByLabelText('Assignee'), 'user-2');
      await user.click(save);

      expect(await panel().findByText('Saved.')).toBeInTheDocument();
      expect(api.callsTo('PATCH', API)[0]?.body).toEqual({
        title: 'Fix signup', // trimmed in the browser, as the server would
        priority: 'high',
        assigneeId: 'user-2',
      });
      expect(screen.getAllByText('Fix signup').length).toBeGreaterThan(0);
      expect(save).toBeDisabled();
    });

    it('clears the assignee and the due date with null', async () => {
      stub({ tasks: [task({ assigneeId: 'user-2', dueDate: '2026-12-31' })] });
      api.on('PATCH', API, ok({ task: task() }));
      const user = userEvent.setup();
      await open();

      await user.selectOptions(await screen.findByLabelText('Assignee'), '');
      await user.clear(panel().getByLabelText('Due date'));
      await user.click(panel().getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(api.callsTo('PATCH', API)).toHaveLength(1));
      expect(api.callsTo('PATCH', API)[0]?.body).toEqual({ assigneeId: null, dueDate: null });
    });

    it('does not send an empty title', async () => {
      stub();
      const user = userEvent.setup();
      await open();

      await user.clear(await screen.findByLabelText('Title'));
      await user.click(panel().getByRole('button', { name: 'Save changes' }));

      expect(await panel().findByRole('alert')).toBeInTheDocument();
      expect(api.callsTo('PATCH', API)).toHaveLength(0);
    });

    it('shows the server’s reason when saving fails, and keeps what was typed', async () => {
      stub();
      api.on(
        'PATCH',
        API,
        failure(400, 'VALIDATION_ERROR', 'That person is not a member of this workspace'),
      );
      const user = userEvent.setup();
      await open();

      await user.type(await screen.findByLabelText('Title'), '!');
      await user.click(panel().getByRole('button', { name: 'Save changes' }));

      expect(await panel().findByText(/not a member of this workspace/)).toBeInTheDocument();
      expect(panel().getByLabelText('Title')).toHaveValue('Fix login!');
    });

    it('keeps showing an assignee who has left as "Former member"', async () => {
      stub({ tasks: [task({ assigneeId: 'user-gone' })] });
      await open();

      expect(await screen.findByLabelText('Assignee')).toHaveDisplayValue('Former member');
    });
  });

  describe('who may change what', () => {
    it.each(['viewer'] as Role[])(
      'shows a %s the details, but no way to change them',
      async (role) => {
        stub({ role, comments: [comment('c1', 'user-2', 'Hello')] });
        await open();

        expect(await panel().findByRole('heading', { name: 'Fix login' })).toBeInTheDocument();
        expect(await panel().findByText('Hello')).toBeInTheDocument();
        expect(panel().queryByLabelText('Title')).not.toBeInTheDocument();
        expect(panel().queryByLabelText('Add a comment')).not.toBeInTheDocument();
        expect(panel().queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
        expect(panel().getByRole('checkbox', { name: 'Bug' })).toBeDisabled();
      },
    );

    it('is read-only for everyone in an archived project', async () => {
      stub({
        proj: project({ archivedAt: '2026-02-01T00:00:00Z' }),
        comments: [comment('c1', 'user-1', 'Mine')],
      });
      await open();

      expect(await panel().findByText('Mine')).toBeInTheDocument();
      expect(panel().queryByLabelText('Title')).not.toBeInTheDocument();
      expect(panel().queryByLabelText('Add a comment')).not.toBeInTheDocument();
      expect(panel().queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
      expect(panel().queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
      expect(panel().queryByRole('button', { name: 'Delete task' })).not.toBeInTheDocument();
    });

    it('lets a member delete only tasks they created', async () => {
      stub({ role: 'member', tasks: [task({ createdBy: 'user-2' })] });
      await open();
      await screen.findByLabelText('Title');
      expect(panel().queryByRole('button', { name: 'Delete task' })).not.toBeInTheDocument();
    });

    it('lets a member delete their own task', async () => {
      stub({ role: 'member', tasks: [task({ createdBy: 'user-1' })] });
      await open();
      await screen.findByLabelText('Title');
      expect(panel().getByRole('button', { name: 'Delete task' })).toBeInTheDocument();
    });
  });

  describe('deleting the task', () => {
    it('asks first, then deletes it and closes the panel', async () => {
      stub();
      api.on('DELETE', API, noContent());
      const user = userEvent.setup();
      await open();

      await user.click(await panel().findByRole('button', { name: 'Delete task' }));
      expect(api.callsTo('DELETE', API)).toHaveLength(0);
      await user.click(panel().getByRole('button', { name: 'Yes, delete task' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(api.callsTo('DELETE', API)).toHaveLength(1);
      expect(screen.queryByRole('link', { name: 'Fix login' })).not.toBeInTheDocument();
    });

    it('changes its mind when asked to cancel', async () => {
      stub();
      const user = userEvent.setup();
      await open();

      await user.click(await panel().findByRole('button', { name: 'Delete task' }));
      await user.click(panel().getByRole('button', { name: 'Cancel' }));

      expect(panel().getByRole('button', { name: 'Delete task' })).toBeInTheDocument();
      expect(api.callsTo('DELETE', API)).toHaveLength(0);
    });

    it('keeps the task and says why when the server refuses', async () => {
      stub();
      api.on('DELETE', API, failure(403, 'FORBIDDEN', 'You do not have permission to do that'));
      const user = userEvent.setup();
      await open();

      await user.click(await panel().findByRole('button', { name: 'Delete task' }));
      await user.click(panel().getByRole('button', { name: 'Yes, delete task' }));

      expect(await panel().findByText(/do not have permission/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Fix login' })).toBeInTheDocument();
    });
  });

  describe('labels', () => {
    it('sends the complete list when one is ticked or unticked', async () => {
      stub({ tasks: [task({ labelIds: ['l1'] })] });
      api.on('PATCH', API, (call) => ok({ task: task(call.body as Partial<Task>) }));
      const user = userEvent.setup();
      await open();

      expect(await panel().findByRole('checkbox', { name: 'Bug' })).toBeChecked();
      await user.click(panel().getByRole('checkbox', { name: 'UI' }));
      await waitFor(() => expect(panel().getByRole('checkbox', { name: 'UI' })).toBeChecked());
      await user.click(panel().getByRole('checkbox', { name: 'Bug' }));
      await waitFor(() => expect(panel().getByRole('checkbox', { name: 'Bug' })).not.toBeChecked());

      expect(api.callsTo('PATCH', API).map((c) => c.body)).toEqual([
        { labelIds: ['l1', 'l2'] },
        { labelIds: ['l2'] },
      ]);
    });

    it('creates a label and puts it on the task', async () => {
      stub();
      api.on(
        'POST',
        '/api/w/acme/labels',
        created({ label: { ...bug, id: 'l9', name: 'Urgent' } }),
      );
      api.on('PATCH', API, (call) => ok({ task: task(call.body as Partial<Task>) }));
      const user = userEvent.setup();
      await open();

      await user.type(await panel().findByLabelText('New label name'), 'Urgent');
      await user.click(panel().getByRole('button', { name: 'Add label' }));

      await waitFor(() => expect(panel().getByRole('checkbox', { name: 'Urgent' })).toBeChecked());
      expect(api.callsTo('POST', '/api/w/acme/labels')[0]?.body).toMatchObject({ name: 'Urgent' });
      expect(api.callsTo('PATCH', API)[0]?.body).toEqual({ labelIds: ['l9'] });
    });

    it('shows the server’s reason when the label name is taken', async () => {
      stub();
      api.on(
        'POST',
        '/api/w/acme/labels',
        failure(409, 'CONFLICT', 'A label with that name already exists'),
      );
      const user = userEvent.setup();
      await open();

      await user.type(await panel().findByLabelText('New label name'), 'bug');
      await user.click(panel().getByRole('button', { name: 'Add label' }));

      expect(await panel().findByText(/already exists/)).toBeInTheDocument();
      expect(api.callsTo('PATCH', API)).toHaveLength(0);
    });
  });

  describe('comments', () => {
    it('lists them oldest first with the author’s name and an "edited" mark', async () => {
      stub({
        comments: [
          comment('c1', 'user-2', 'First!'),
          comment('c2', 'user-gone', 'Old one', '2026-02-02T00:00:00Z'),
        ],
      });
      await open();

      expect(await panel().findByText('First!')).toBeInTheDocument();
      expect(
        within(panel().getByRole('region', { name: /Comments/ })).getByText('Ben'),
      ).toBeInTheDocument();
      expect(panel().getByText('Former member')).toBeInTheDocument();
      expect(panel().getByText('(edited)')).toBeInTheDocument();
      expect(panel().getByRole('heading', { name: 'Comments (2)' })).toBeInTheDocument();
    });

    it('adds a comment at the end', async () => {
      stub({ comments: [comment('c1', 'user-2', 'First!')] });
      api.on(
        'POST',
        `${API}/comments`,
        created({ comment: comment('c9', 'user-1', 'Looks good') }),
      );
      const user = userEvent.setup();
      await open();

      await user.type(await panel().findByLabelText('Add a comment'), '  Looks good ');
      await user.click(panel().getByRole('button', { name: 'Comment' }));

      expect(await panel().findByText('Looks good')).toBeInTheDocument();
      expect(api.callsTo('POST', `${API}/comments`)[0]?.body).toEqual({ body: 'Looks good' });
      expect(panel().getByLabelText('Add a comment')).toHaveValue('');
      expect(panel().getByRole('heading', { name: 'Comments (2)' })).toBeInTheDocument();
    });

    it('will not post an empty comment', async () => {
      stub();
      await open();
      expect(await panel().findByRole('button', { name: 'Comment' })).toBeDisabled();
    });

    it('lets people edit only their own comments', async () => {
      stub({ comments: [comment('c1', 'user-2', 'Ben says'), comment('c2', 'user-1', 'I say')] });
      api.on(
        'PATCH',
        `${API}/comments/c2`,
        ok({ comment: comment('c2', 'user-1', 'I said', '2026-03-01T00:00:00Z') }),
      );
      const user = userEvent.setup();
      await open();

      await panel().findByText('I say');
      expect(panel().getAllByRole('button', { name: 'Edit' })).toHaveLength(1); // not on Ben's, even as owner
      await user.click(panel().getByRole('button', { name: 'Edit' }));
      await user.clear(panel().getByLabelText('Edit comment'));
      await user.type(panel().getByLabelText('Edit comment'), 'I said');
      await user.click(panel().getByRole('button', { name: 'Save' }));

      expect(await panel().findByText('I said')).toBeInTheDocument();
      expect(panel().getByText('(edited)')).toBeInTheDocument();
      expect(api.callsTo('PATCH', `${API}/comments/c2`)[0]?.body).toEqual({ body: 'I said' });
    });

    it('lets owners delete anyone’s comment, after asking', async () => {
      stub({ comments: [comment('c1', 'user-2', 'Ben says')] });
      api.on('DELETE', `${API}/comments/c1`, noContent());
      const user = userEvent.setup();
      await open();

      await user.click(await panel().findByRole('button', { name: 'Delete' }));
      await user.click(panel().getByRole('button', { name: 'Yes, delete' }));

      await waitFor(() => expect(panel().queryByText('Ben says')).not.toBeInTheDocument());
      expect(panel().getByRole('heading', { name: 'Comments (0)' })).toBeInTheDocument();
    });

    it('lets a member delete only their own comments', async () => {
      stub({
        role: 'member',
        comments: [comment('c1', 'user-2', 'Ben says'), comment('c2', 'user-1', 'I say')],
      });
      await open();

      await panel().findByText('I say');
      expect(panel().getAllByRole('button', { name: 'Delete' })).toHaveLength(1);
    });

    it('loads more when there are more than one page', async () => {
      stub({ comments: [comment('c1', 'user-2', 'One')], total: 2 });
      api.on(
        'GET',
        `${API}/comments?limit=50&offset=1`,
        ok({ comments: [comment('c2', 'user-2', 'Two')], total: 2 }),
      );
      const user = userEvent.setup();
      await open();

      await user.click(await panel().findByRole('button', { name: /Show more/ }));

      expect(await panel().findByText('Two')).toBeInTheDocument();
      expect(panel().queryByRole('button', { name: /Show more/ })).not.toBeInTheDocument();
    });

    it('shows the server’s reason when a comment cannot be posted', async () => {
      stub();
      api.on(
        'POST',
        `${API}/comments`,
        failure(409, 'CONFLICT', 'This project is archived. Restore it to make changes'),
      );
      const user = userEvent.setup();
      await open();

      await user.type(await panel().findByLabelText('Add a comment'), 'Hi');
      await user.click(panel().getByRole('button', { name: 'Comment' }));

      expect(await panel().findByText(/archived/)).toBeInTheDocument();
      expect(panel().getByLabelText('Add a comment')).toHaveValue('Hi');
    });
  });
});
