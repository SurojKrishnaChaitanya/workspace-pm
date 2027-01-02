import type { AuditEvent, Member, Role } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aUser, failure, installFakeApi, ok } from '../test/fake-api';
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
const people = [member('user-1', 'Asha', 'owner'), member('user-2', 'Ben', 'admin')];
const event = (id: string, over: Partial<AuditEvent> = {}): AuditEvent => ({
  id,
  action: 'project.created',
  actorId: 'user-1',
  actorRole: 'owner',
  target: { type: 'project', id: 'p1', label: 'Website' },
  details: { key: 'WEB' },
  createdAt: '2026-03-01T10:00:00Z',
  ...over,
});

describe('activity page', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stub(role: Role, as = 'user-1') {
    api.loggedInAs(aUser({ id: as, name: as === 'user-1' ? 'Asha' : 'Ben' }));
    api.on('GET', '/api/w/acme', ok({ workspace: acme, role }));
    api.on('GET', '/api/w/acme/members', ok({ members: people }));
  }

  it('shows events as sentences, newest first, with the person who did them', async () => {
    stub('owner');
    api.on(
      'GET',
      '/api/w/acme/audit',
      ok({
        events: [
          event('2', {
            action: 'member.role_changed',
            actorId: 'user-2',
            target: { type: 'member', id: 'u3', label: 'Cara' },
            details: { from: 'member', to: 'admin' },
          }),
          event('1'),
          event('0', {
            actorId: 'gone-user',
            action: 'label.created',
            target: { type: 'label', id: 'l', label: 'Bug' },
          }),
        ],
        nextCursor: null,
      }),
    );
    renderApp('/w/acme/activity');

    const list = await screen.findByRole('list', { name: 'Activity' });
    const rows = within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(rows[0]).toContain('Ben changed the role of Cara from member to admin');
    expect(rows[1]).toContain('Asha created the project “Website”');
    // Names come from the current member list; someone who left reads as a former member
    await waitFor(() => expect(rows[2]).toContain('A former member created the label “Bug”'));
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('says so when there is nothing yet', async () => {
    stub('admin', 'user-2');
    api.on('GET', '/api/w/acme/audit', ok({ events: [], nextCursor: null }));
    renderApp('/w/acme/activity');
    expect(await screen.findByText('Nothing here yet.')).toBeInTheDocument();
  });

  it('loads more with the cursor and appends', async () => {
    stub('owner');
    api.on('GET', '/api/w/acme/audit', ok({ events: [event('2')], nextCursor: 'c2' }));
    api.on(
      'GET',
      '/api/w/acme/audit?cursor=c2',
      ok({
        events: [event('1', { action: 'project.archived' })],
        nextCursor: null,
      }),
    );
    renderApp('/w/acme/activity');

    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(screen.getByText(/archived the project/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('filters by event type, starting again from the newest', async () => {
    stub('owner');
    api.on('GET', '/api/w/acme/audit', ok({ events: [event('2'), event('1')], nextCursor: null }));
    api.on(
      'GET',
      '/api/w/acme/audit?action=label.created',
      ok({
        events: [
          event('3', { action: 'label.created', target: { type: 'label', id: 'l', label: 'Bug' } }),
        ],
        nextCursor: null,
      }),
    );
    renderApp('/w/acme/activity');
    await screen.findByRole('list', { name: 'Activity' });

    await userEvent.selectOptions(screen.getByLabelText('Filter by event type'), 'Label created');
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(screen.getByText(/created the label “Bug”/)).toBeInTheDocument();
  });

  it('shows an error when the log cannot be loaded', async () => {
    stub('owner');
    api.on('GET', '/api/w/acme/audit', failure(500, 'INTERNAL_ERROR', 'Something broke'));
    renderApp('/w/acme/activity');
    expect(await screen.findByText('Something broke')).toBeInTheDocument();
  });

  it.each(['member', 'viewer'] as const)(
    'tells a %s it is not for them, without asking the server',
    async (role) => {
      stub(role, 'user-2');
      renderApp('/w/acme/activity');
      expect(
        await screen.findByText('Only owners and admins can see the activity log.'),
      ).toBeInTheDocument();
      expect(api.calls.some((c) => c.path.includes('/audit'))).toBe(false);
    },
  );

  it('links to the page from the workspace page for owners and admins only', async () => {
    stub('admin', 'user-2');
    api.on('GET', '/api/w/acme/projects', ok({ projects: [] }));
    const { unmount } = renderApp('/w/acme');
    expect(await screen.findByRole('link', { name: 'Activity' })).toHaveAttribute(
      'href',
      '/w/acme/activity',
    );
    unmount();

    stub('member', 'user-2');
    renderApp('/w/acme');
    await screen.findByRole('link', { name: 'Team settings' });
    expect(screen.queryByRole('link', { name: 'Activity' })).not.toBeInTheDocument();
  });
});
