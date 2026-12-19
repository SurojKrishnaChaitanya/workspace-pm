import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aUser, created, failure, installFakeApi, noContent, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const location = () => screen.getByTestId('location').textContent;

describe('login, signup and route protection', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('protected pages', () => {
    it('sends a visitor who is not logged in to the login page, remembering where they wanted to go', async () => {
      api.anonymous();

      renderApp('/w/acme');

      await screen.findByRole('heading', { name: 'Log in' });
      expect(location()).toBe('/login?next=%2Fw%2Facme');
    });

    it('shows the workspaces to a logged-in user', async () => {
      api.loggedInAs();
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));

      renderApp('/');

      await screen.findByRole('heading', { name: 'Your workspaces' });
      expect(screen.getByText('Asha')).toBeInTheDocument();
    });

    it('keeps logged-in users away from the login page', async () => {
      api.loggedInAs();
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));

      renderApp('/login');

      await screen.findByRole('heading', { name: 'Your workspaces' });
      expect(location()).toBe('/');
    });

    it('does not log anyone out on screen just because the network blipped', async () => {
      api.on('GET', '/api/auth/me', () => {
        throw new TypeError('Failed to fetch');
      });

      renderApp('/login');

      // Nothing proves they are logged in, so the login page is the safe place to be
      await screen.findByRole('heading', { name: 'Log in' });
    });
  });

  describe('log in', () => {
    it('logs in and goes to the page they were headed for', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/login', ok({ user: aUser() }));
      api.on(
        'GET',
        '/api/w/acme',
        ok({ workspace: { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' }, role: 'owner' }),
      );
      const user = userEvent.setup();
      renderApp('/login?next=%2Fw%2Facme');

      await user.type(await screen.findByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'correct horse battery');
      await user.click(screen.getByRole('button', { name: 'Log in' }));

      await screen.findByRole('heading', { name: 'Acme' });
      expect(location()).toBe('/w/acme');
      expect(api.callsTo('POST', '/api/auth/login')[0]?.body).toEqual({
        email: 'asha@example.com',
        password: 'correct horse battery',
      });
    });

    it('ignores a "next" that points to another site', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/login', ok({ user: aUser() }));
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
      const user = userEvent.setup();
      renderApp('/login?next=https%3A%2F%2Fevil.example');

      await user.type(await screen.findByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'whatever-password');
      await user.click(screen.getByRole('button', { name: 'Log in' }));

      await screen.findByRole('heading', { name: 'Your workspaces' });
      expect(location()).toBe('/');
    });

    it('explains empty or invalid fields without calling the server', async () => {
      api.anonymous();
      const user = userEvent.setup();
      renderApp('/login');

      await user.click(await screen.findByRole('button', { name: 'Log in' }));

      expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
      expect(screen.getByText('Password is required')).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/auth/login')).toHaveLength(0);
    });

    it('shows the server message for wrong credentials and keeps the form usable', async () => {
      api.anonymous();
      api.on(
        'POST',
        '/api/auth/login',
        failure(401, 'UNAUTHENTICATED', 'Invalid email or password'),
      );
      const user = userEvent.setup();
      renderApp('/login');

      await user.type(await screen.findByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'wrong-password');
      await user.click(screen.getByRole('button', { name: 'Log in' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
      expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled();
    });

    it('says so when the server cannot be reached', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/login', () => {
        throw new TypeError('Failed to fetch');
      });
      const user = userEvent.setup();
      renderApp('/login');

      await user.type(await screen.findByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'some-password');
      await user.click(screen.getByRole('button', { name: 'Log in' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach the server');
    });

    it('sends only one request when the button is pressed twice quickly', async () => {
      api.anonymous();
      let release: () => void = () => undefined;
      api.on(
        'POST',
        '/api/auth/login',
        () =>
          new Promise((resolve) => {
            release = () => resolve(ok({ user: aUser() }));
          }),
      );
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
      const user = userEvent.setup();
      renderApp('/login');

      await user.type(await screen.findByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'some-password');
      await user.click(screen.getByRole('button', { name: 'Log in' }));
      await user.click(screen.getByRole('button', { name: 'Logging in…' }));
      release();

      await screen.findByRole('heading', { name: 'Your workspaces' });
      expect(api.callsTo('POST', '/api/auth/login')).toHaveLength(1);
    });
    it('ignores a second submit that arrives in the same instant (Enter pressed twice)', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/login', () => new Promise(() => undefined)); // never answers
      const user = userEvent.setup();
      renderApp('/login');
      await user.type(await screen.findByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'some-password');

      const form = screen
        .getByRole('button', { name: 'Log in' })
        .closest('form') as HTMLFormElement;
      fireEvent.submit(form);
      fireEvent.submit(form);

      await waitFor(() => expect(api.callsTo('POST', '/api/auth/login')).toHaveLength(1));
    });
  });

  describe('sign up', () => {
    it('creates the account and lands on the workspaces page with a verify reminder', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/signup', created({ user: aUser({ emailVerified: false }) }));
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
      const user = userEvent.setup();
      renderApp('/signup');

      await user.type(await screen.findByLabelText('Your name'), 'Asha');
      await user.type(screen.getByLabelText('Email'), 'Asha@Example.com');
      await user.type(screen.getByLabelText('Password'), 'correct horse battery');
      await user.click(screen.getByRole('button', { name: 'Create account' }));

      await screen.findByRole('heading', { name: 'Your workspaces' });
      expect(screen.getByText(/Confirm your email address/)).toBeInTheDocument();
      // The same trimming and lower-casing as the server applies
      expect(api.callsTo('POST', '/api/auth/signup')[0]?.body).toMatchObject({
        email: 'asha@example.com',
      });
    });

    it('shows the password rule before calling the server', async () => {
      api.anonymous();
      const user = userEvent.setup();
      renderApp('/signup');

      await user.type(await screen.findByLabelText('Your name'), 'Asha');
      await user.type(screen.getByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'short');
      await user.click(screen.getByRole('button', { name: 'Create account' }));

      expect(
        await screen.findByText('Password must be at least 10 characters'),
      ).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/auth/signup')).toHaveLength(0);
    });

    it("puts the server's field messages next to the right fields", async () => {
      api.anonymous();
      api.on(
        'POST',
        '/api/auth/signup',
        failure(400, 'VALIDATION_ERROR', 'Validation failed', [
          { in: 'body', path: 'email', message: 'Enter a valid email address' },
        ]),
      );
      const user = userEvent.setup();
      renderApp('/signup');

      await user.type(await screen.findByLabelText('Your name'), 'Asha');
      await user.type(screen.getByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'correct horse battery');
      await user.click(screen.getByRole('button', { name: 'Create account' }));

      expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
      expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    });
  });

  describe('log out', () => {
    it('logs out and returns to the login page', async () => {
      api.loggedInAs();
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
      api.on('POST', '/api/auth/logout', noContent());
      const user = userEvent.setup();
      renderApp('/');

      await user.click(await screen.findByRole('button', { name: 'Log out' }));

      await screen.findByRole('heading', { name: 'Log in' });
      expect(api.callsTo('POST', '/api/auth/logout')).toHaveLength(1);
    });

    it('still logs out on screen when the server call fails', async () => {
      api.loggedInAs();
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
      api.on('POST', '/api/auth/logout', failure(500, 'INTERNAL_ERROR', 'boom'));
      const user = userEvent.setup();
      renderApp('/');

      await user.click(await screen.findByRole('button', { name: 'Log out' }));

      await waitFor(() => expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull());
    });
  });

  it('shows a page for addresses that do not exist', async () => {
    api.anonymous();

    renderApp('/nothing-here');

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});
