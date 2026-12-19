import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aUser, created, failure, installFakeApi, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const acme = { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' as const };
const location = () => screen.getByTestId('location').textContent;

describe('workspaces', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
    api.loggedInAs();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists your workspaces with your role in each', async () => {
    api.on(
      'GET',
      '/api/workspaces',
      ok({
        workspaces: [
          { workspace: acme, role: 'owner' },
          { workspace: { ...acme, id: 'w2', name: 'Beta', slug: 'beta' }, role: 'viewer' },
        ],
      }),
    );

    renderApp('/');

    expect(await screen.findByRole('link', { name: /Acme/ })).toHaveAttribute('href', '/w/acme');
    expect(screen.getByRole('link', { name: /Beta/ })).toHaveTextContent('viewer');
  });

  it('invites the person to create their first workspace', async () => {
    api.on('GET', '/api/workspaces', ok({ workspaces: [] }));

    renderApp('/');

    expect(await screen.findByText(/not in any workspace yet/)).toBeInTheDocument();
  });

  it('can retry when loading fails', async () => {
    let attempt = 0;
    api.on('GET', '/api/workspaces', () =>
      ++attempt === 1
        ? failure(500, 'INTERNAL_ERROR', 'Something went wrong')
        : ok({ workspaces: [] }),
    );
    const user = userEvent.setup();
    renderApp('/');

    await user.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(/not in any workspace yet/)).toBeInTheDocument();
  });

  it('creates a workspace and opens it', async () => {
    api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
    api.on('POST', '/api/workspaces', created({ workspace: acme, role: 'owner' }));
    api.on('GET', '/api/w/acme', ok({ workspace: acme, role: 'owner' }));
    const user = userEvent.setup();
    renderApp('/');

    await user.type(await screen.findByLabelText('Workspace name'), '  Acme  ');
    await user.click(screen.getByRole('button', { name: 'Create workspace' }));

    await screen.findByRole('heading', { name: 'Acme' });
    expect(location()).toBe('/w/acme');
    expect(api.callsTo('POST', '/api/workspaces')[0]?.body).toEqual({ name: 'Acme' });
  });

  it('checks the name before calling the server', async () => {
    api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
    const user = userEvent.setup();
    renderApp('/');

    await user.type(await screen.findByLabelText('Workspace name'), 'A');
    await user.click(screen.getByRole('button', { name: 'Create workspace' }));

    expect(await screen.findByText('Name must be at least 2 characters')).toBeInTheDocument();
    expect(api.callsTo('POST', '/api/workspaces')).toHaveLength(0);
  });

  it('explains that the email must be verified before creating a workspace', async () => {
    api.loggedInAs(aUser({ emailVerified: false }));
    api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
    api.on(
      'POST',
      '/api/workspaces',
      failure(403, 'FORBIDDEN', 'Verify your email address to continue'),
    );
    api.on('POST', '/api/auth/resend-verification', ok({ message: 'sent' }));
    const user = userEvent.setup();
    renderApp('/');

    await user.type(await screen.findByLabelText('Workspace name'), 'Acme');
    await user.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(
      await screen.findAllByText(
        /Verify your email address to continue|Confirm your email address/,
      ),
    ).not.toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Resend verification email' }));
    expect(await screen.findByText('Sent. Check your inbox.')).toBeInTheDocument();
  });

  describe('a single workspace', () => {
    it('shows the name and your role', async () => {
      api.on('GET', '/api/w/acme', ok({ workspace: acme, role: 'admin' }));

      renderApp('/w/acme');

      expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument();
      expect(screen.getByText('admin')).toBeInTheDocument();
    });

    it('does not reveal whether a workspace exists when you are not in it', async () => {
      api.on('GET', '/api/w/secret', failure(404, 'NOT_FOUND', 'Workspace not found'));

      renderApp('/w/secret');

      expect(
        await screen.findByRole('heading', { name: 'Workspace not found' }),
      ).toBeInTheDocument();
      expect(screen.getByText(/may not exist, or you may not be a member/)).toBeInTheDocument();
    });

    it('goes back to the login page when the session cannot be renewed', async () => {
      let first = true;
      api.on('GET', '/api/auth/me', () =>
        first ? ok({ user: aUser() }) : failure(401, 'UNAUTHENTICATED', 'x'),
      );
      api.on('GET', '/api/w/acme', () => {
        first = false;
        return failure(401, 'UNAUTHENTICATED', 'Invalid or expired session');
      });
      api.on('POST', '/api/auth/refresh', failure(401, 'UNAUTHENTICATED', 'Invalid session'));

      renderApp('/w/acme');

      await screen.findByRole('heading', { name: 'Log in' });
      expect(location()).toBe('/login?next=%2Fw%2Facme');
    });
  });
});
