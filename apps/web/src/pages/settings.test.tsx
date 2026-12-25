import type { Invitation, Label, Member, Role } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aUser, created, failure, installFakeApi, noContent, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const acme = { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' as const };
const member = (userId: string, name: string, role: Role): Member => ({
  userId,
  name,
  email: `${name.toLowerCase()}@example.com`,
  role,
  joinedAt: '2026-01-01T00:00:00Z',
});
const people = [
  member('user-1', 'Asha', 'owner'),
  member('user-2', 'Ben', 'admin'),
  member('user-3', 'Cara', 'member'),
  member('user-4', 'Dev', 'viewer'),
];
const invite = (id: string, email: string): Invitation => ({
  id,
  email,
  role: 'member',
  createdAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-02-01T00:00:00Z',
});
const bug: Label = { id: 'l1', name: 'Bug', color: '#b42318', createdAt: '2026-01-01T00:00:00Z' };
/** The list row of a person, invitation or label. Waits for it, since lists load after the page. */
const rowOf = async (name: string) =>
  within(
    (await screen.findByText(name, { selector: 'strong, .chip' })).closest('li') as HTMLElement,
  );

describe('team settings', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Signs in as the person with this id (and the role they hold in `people`). */
  function stub(
    as: string,
    { invitations = [invite('i1', 'new@example.com')] as Invitation[] } = {},
  ) {
    const me = people.find((p) => p.userId === as) as Member;
    api.loggedInAs(aUser({ id: me.userId, name: me.name, email: me.email }));
    api.on('GET', '/api/w/acme', ok({ workspace: acme, role: me.role }));
    api.on('GET', '/api/w/acme/members', ok({ members: people }));
    api.on('GET', '/api/w/acme/invitations', ok({ invitations }));
    api.on('GET', '/api/w/acme/labels', ok({ labels: [bug] }));
  }

  it('shows an owner everything, with no controls on their own row', async () => {
    stub('user-1');
    renderApp('/w/acme/settings');

    expect(await screen.findByRole('heading', { name: 'Team settings' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Acme');
    expect(await screen.findByLabelText('Role of Ben')).toHaveValue('admin');
    expect(screen.getByLabelText('Role of Dev')).toBeInTheDocument();
    expect(screen.queryByLabelText('Role of Asha')).not.toBeInTheDocument();
    expect((await rowOf('Asha')).queryByRole('button')).not.toBeInTheDocument(); // an owner cannot leave
    expect(await screen.findByText('new@example.com')).toBeInTheDocument();
  });

  it('offers an owner admin, member and viewer, and an admin only member and viewer', async () => {
    stub('user-1');
    const { unmount } = renderApp('/w/acme/settings');
    const options = async () =>
      within(await screen.findByLabelText('Role of Cara'))
        .getAllByRole('option')
        .map((o) => o.textContent);
    expect(await options()).toEqual(['admin', 'member', 'viewer']);
    unmount();

    stub('user-2');
    renderApp('/w/acme/settings');
    expect(await options()).toEqual(['member', 'viewer']);
  });

  it('lets an admin manage members and viewers, but not the owner or another admin', async () => {
    stub('user-2');
    renderApp('/w/acme/settings');

    await screen.findByLabelText('Role of Cara');
    expect(screen.getByLabelText('Role of Dev')).toBeInTheDocument();
    expect(screen.queryByLabelText('Role of Asha')).not.toBeInTheDocument();
    expect((await rowOf('Asha')).getByText('owner')).toBeInTheDocument();
    expect((await rowOf('Ben')).queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('changes a role, then shows what the server now holds', async () => {
    stub('user-1');
    let cara: Role = 'member';
    api.on('GET', '/api/w/acme/members', () =>
      ok({ members: people.map((p) => (p.userId === 'user-3' ? { ...p, role: cara } : p)) }),
    );
    api.on('PATCH', '/api/w/acme/members/user-3', (call) => {
      cara = (call.body as { role: Role }).role;
      return noContent();
    });
    const user = userEvent.setup();
    renderApp('/w/acme/settings');

    await user.selectOptions(await screen.findByLabelText('Role of Cara'), 'viewer');

    await waitFor(() => expect(screen.getByLabelText('Role of Cara')).toHaveValue('viewer'));
    expect(api.callsTo('PATCH', '/api/w/acme/members/user-3')[0]?.body).toEqual({ role: 'viewer' });
  });

  it('removes a member only after asking', async () => {
    stub('user-1');
    let remaining = people;
    api.on('GET', '/api/w/acme/members', () => ok({ members: remaining }));
    api.on('DELETE', '/api/w/acme/members/user-4', () => {
      remaining = people.filter((p) => p.userId !== 'user-4');
      return noContent();
    });
    const user = userEvent.setup();
    renderApp('/w/acme/settings');

    await user.click((await rowOf('Dev')).getByRole('button', { name: 'Remove' }));
    expect(api.callsTo('DELETE', '/api/w/acme/members/user-4')).toHaveLength(0);
    await user.click((await rowOf('Dev')).getByRole('button', { name: 'Yes, remove' }));

    await waitFor(() => expect(screen.queryByText('Dev')).not.toBeInTheDocument());
  });

  it('shows the server’s reason when a change is refused, and the list as it really is', async () => {
    stub('user-1');
    api.on(
      'PATCH',
      '/api/w/acme/members/user-3',
      failure(403, 'FORBIDDEN', 'You cannot change that role'),
    );
    const user = userEvent.setup();
    renderApp('/w/acme/settings');

    await user.selectOptions(await screen.findByLabelText('Role of Cara'), 'viewer');

    expect(await screen.findByText('You cannot change that role')).toBeInTheDocument();
    expect(screen.getByLabelText('Role of Cara')).toHaveValue('member');
  });

  describe('a member', () => {
    it('sees the team but cannot rename, invite or change anyone', async () => {
      stub('user-3');
      renderApp('/w/acme/settings');

      await screen.findByText('Ben');
      expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Invitations' })).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
      expect(api.callsTo('GET', '/api/w/acme/invitations')).toHaveLength(0);
    });

    it('can leave the workspace, and lands on the workspace list', async () => {
      stub('user-3');
      api.on('DELETE', '/api/w/acme/members/user-3', noContent());
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
      const user = userEvent.setup();
      renderApp('/w/acme/settings');

      await user.click(
        await (await rowOf('Cara')).findByRole('button', { name: 'Leave workspace' }),
      );
      await user.click((await rowOf('Cara')).getByRole('button', { name: 'Yes, leave workspace' }));

      await waitFor(() =>
        expect(api.callsTo('DELETE', '/api/w/acme/members/user-3')).toHaveLength(1),
      );
      expect(await screen.findByLabelText('Workspace name')).toBeInTheDocument();
    });

    it('can add labels but not delete them', async () => {
      stub('user-3');
      api.on('POST', '/api/w/acme/labels', created({ label: { ...bug, id: 'l2', name: 'UI' } }));
      const user = userEvent.setup();
      renderApp('/w/acme/settings');

      await user.type(await screen.findByLabelText('Label name'), 'UI');
      await user.click(screen.getByRole('button', { name: 'Add label' }));

      expect(await screen.findByText('UI')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    });
  });

  describe('a viewer', () => {
    it('only looks', async () => {
      stub('user-4');
      renderApp('/w/acme/settings');

      await screen.findByText('Bug');
      expect(screen.queryByLabelText('Label name')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    });
  });

  it('renames the workspace', async () => {
    stub('user-1');
    api.on(
      'PATCH',
      '/api/w/acme',
      ok({ workspace: { ...acme, name: 'Acme Corp' }, role: 'owner' }),
    );
    const user = userEvent.setup();
    renderApp('/w/acme/settings');

    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, '  Acme Corp ');
    await user.click(screen.getByRole('button', { name: 'Rename' }));

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(api.callsTo('PATCH', '/api/w/acme')[0]?.body).toEqual({ name: 'Acme Corp' });
    expect(screen.getByRole('link', { name: 'Acme Corp' })).toBeInTheDocument();
  });

  it('checks the new name before calling the server', async () => {
    stub('user-1');
    const user = userEvent.setup();
    renderApp('/w/acme/settings');

    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'A');
    await user.click(screen.getByRole('button', { name: 'Rename' }));

    expect(await screen.findByText(/at least 2 characters/)).toBeInTheDocument();
    expect(api.callsTo('PATCH', '/api/w/acme')).toHaveLength(0);
  });

  describe('invitations', () => {
    it('sends one and lists it', async () => {
      stub('user-1');
      api.on(
        'POST',
        '/api/w/acme/invitations',
        created({ invitation: invite('i2', 'dana@example.com') }),
      );
      const user = userEvent.setup();
      renderApp('/w/acme/settings');

      await user.type(await screen.findByLabelText('Email'), ' Dana@Example.com ');
      await user.selectOptions(screen.getByLabelText('Role'), 'viewer');
      await user.click(screen.getByRole('button', { name: 'Send invitation' }));

      expect(await screen.findByText('dana@example.com')).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/w/acme/invitations')[0]?.body).toEqual({
        email: 'dana@example.com',
        role: 'viewer',
      });
      expect(screen.getByLabelText('Email')).toHaveValue('');
    });

    it('rejects a bad address before calling the server', async () => {
      stub('user-1');
      const user = userEvent.setup();
      renderApp('/w/acme/settings');

      await user.type(await screen.findByLabelText('Email'), 'nope');
      await user.click(screen.getByRole('button', { name: 'Send invitation' }));

      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/w/acme/invitations')).toHaveLength(0);
    });

    it('lets an admin invite only members and viewers', async () => {
      stub('user-2');
      renderApp('/w/acme/settings');

      const roles = within(await screen.findByLabelText('Role')).getAllByRole('option');
      expect(roles.map((o) => o.textContent)).toEqual(['member', 'viewer']);
    });

    it('revokes one after asking', async () => {
      stub('user-1');
      api.on('DELETE', '/api/w/acme/invitations/i1', noContent());
      const user = userEvent.setup();
      renderApp('/w/acme/settings');

      await user.click(
        await (await rowOf('new@example.com')).findByRole('button', { name: 'Revoke' }),
      );
      await user.click(
        (await rowOf('new@example.com')).getByRole('button', { name: 'Yes, revoke' }),
      );

      await waitFor(() => expect(screen.queryByText('new@example.com')).not.toBeInTheDocument());
      expect(screen.getByText('No open invitations.')).toBeInTheDocument();
    });
  });

  it('lets an owner delete a label, after asking', async () => {
    stub('user-1');
    api.on('DELETE', '/api/w/acme/labels/l1', noContent());
    const user = userEvent.setup();
    renderApp('/w/acme/settings');

    await user.click(await (await rowOf('Bug')).findByRole('button', { name: 'Delete' }));
    await user.click((await rowOf('Bug')).getByRole('button', { name: 'Yes, delete label' }));

    await waitFor(() => expect(screen.queryByText('Bug')).not.toBeInTheDocument());
  });

  it('answers "not found" without saying whether the workspace exists', async () => {
    api.loggedInAs(aUser());
    api.on('GET', '/api/w/secret', failure(404, 'NOT_FOUND', 'Workspace not found'));
    renderApp('/w/secret/settings');

    expect(await screen.findByRole('heading', { name: 'Workspace not found' })).toBeInTheDocument();
  });

  it('is reachable from the workspace page', async () => {
    api.loggedInAs(aUser());
    api.on('GET', '/api/w/acme', ok({ workspace: acme, role: 'member' }));
    api.on('GET', '/api/w/acme/projects', ok({ projects: [] }));
    renderApp('/w/acme');

    expect(await screen.findByRole('link', { name: 'Team settings' })).toHaveAttribute(
      'href',
      '/w/acme/settings',
    );
  });
});
