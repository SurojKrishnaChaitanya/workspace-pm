import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aUser, failure, installFakeApi, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const TOKEN = 'a'.repeat(43);
const location = () => screen.getByTestId('location').textContent;

describe('pages reached from email links', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('verify email', () => {
    it('uses the link once and confirms', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/verify-email', ok({ message: 'ok' }));

      renderApp(`/verify-email?token=${TOKEN}`);

      expect(await screen.findByText('Your email address is confirmed.')).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/auth/verify-email')).toHaveLength(1);
      expect(api.callsTo('POST', '/api/auth/verify-email')[0]?.body).toEqual({ token: TOKEN });
    });

    it('shows why it failed, and how to get a new link', async () => {
      api.anonymous();
      api.on(
        'POST',
        '/api/auth/verify-email',
        failure(400, 'BAD_REQUEST', 'This verification link is invalid or has expired'),
      );

      renderApp(`/verify-email?token=${TOKEN}`);

      expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired');
      expect(screen.getByText(/Resend verification email/)).toBeInTheDocument();
    });

    it('does not call the server when the link has no token', async () => {
      api.anonymous();

      renderApp('/verify-email');

      expect(await screen.findByRole('alert')).toHaveTextContent('incomplete');
      expect(api.callsTo('POST', '/api/auth/verify-email')).toHaveLength(0);
    });

    it('updates a logged-in user so the reminder banner goes away', async () => {
      let verified = false;
      api.on('GET', '/api/auth/me', () => ok({ user: aUser({ emailVerified: verified }) }));
      api.on('POST', '/api/auth/verify-email', () => {
        verified = true;
        return ok({ message: 'ok' });
      });
      api.on('GET', '/api/workspaces', ok({ workspaces: [] }));
      const user = userEvent.setup();

      renderApp(`/verify-email?token=${TOKEN}`);
      await user.click(await screen.findByRole('link', { name: 'Continue' }));

      await screen.findByRole('heading', { name: 'Your workspaces' });
      expect(screen.queryByText(/Confirm your email address/)).toBeNull();
    });
  });

  describe('forgot and reset password', () => {
    it('gives the same answer whether or not the email has an account', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/forgot-password', ok({ message: 'x' }));
      const user = userEvent.setup();
      renderApp('/forgot-password');

      await user.type(await screen.findByLabelText('Email'), 'nobody@example.com');
      await user.click(screen.getByRole('button', { name: 'Send reset link' }));

      expect(await screen.findByText(/If an account exists for that email/)).toBeInTheDocument();
    });

    it('changes the password with the token from the link', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/reset-password', ok({ message: 'done' }));
      const user = userEvent.setup();
      renderApp(`/reset-password?token=${TOKEN}`);

      await user.type(await screen.findByLabelText('New password'), 'a brand new password');
      await user.type(screen.getByLabelText('Repeat the new password'), 'a brand new password');
      await user.click(screen.getByRole('button', { name: 'Change password' }));

      expect(await screen.findByText(/Your password was changed/)).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/auth/reset-password')[0]?.body).toEqual({
        token: TOKEN,
        password: 'a brand new password',
      });
    });

    it('catches a typo in the repeated password without calling the server', async () => {
      api.anonymous();
      const user = userEvent.setup();
      renderApp(`/reset-password?token=${TOKEN}`);

      await user.type(await screen.findByLabelText('New password'), 'a brand new password');
      await user.type(screen.getByLabelText('Repeat the new password'), 'a brand new passw0rd');
      await user.click(screen.getByRole('button', { name: 'Change password' }));

      expect(await screen.findByText('Passwords do not match')).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/auth/reset-password')).toHaveLength(0);
    });

    it('offers a new link when the old one is used up', async () => {
      api.anonymous();
      api.on(
        'POST',
        '/api/auth/reset-password',
        failure(400, 'BAD_REQUEST', 'This reset link is invalid or has expired'),
      );
      const user = userEvent.setup();
      renderApp(`/reset-password?token=${TOKEN}`);

      await user.type(await screen.findByLabelText('New password'), 'a brand new password');
      await user.type(screen.getByLabelText('Repeat the new password'), 'a brand new password');
      await user.click(screen.getByRole('button', { name: 'Change password' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired');
      expect(screen.getByRole('link', { name: 'Request a new link' })).toBeInTheDocument();
    });

    it('explains a reset link that has no token', async () => {
      api.anonymous();

      renderApp('/reset-password');

      expect(await screen.findByRole('alert')).toHaveTextContent('incomplete');
    });
  });

  describe('accept invitation', () => {
    const invitationUrl = `/accept-invitation?token=${TOKEN}`;

    it('asks an anonymous visitor to log in first, then brings them back to the invitation', async () => {
      api.anonymous();
      api.on('POST', '/api/auth/login', ok({ user: aUser() }));
      const user = userEvent.setup();

      renderApp(invitationUrl);
      await screen.findByRole('heading', { name: 'Log in' });
      expect(location()).toBe(`/login?next=${encodeURIComponent(invitationUrl)}`);

      await user.type(screen.getByLabelText('Email'), 'asha@example.com');
      await user.type(screen.getByLabelText('Password'), 'some-password');
      await user.click(screen.getByRole('button', { name: 'Log in' }));

      await screen.findByRole('heading', { name: 'You have been invited' });
      expect(location()).toBe(invitationUrl);
    });

    it('joins the workspace and opens it', async () => {
      api.loggedInAs();
      api.on(
        'POST',
        '/api/invitations/accept',
        ok({ workspace: { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' }, role: 'viewer' }),
      );
      api.on(
        'GET',
        '/api/w/acme',
        ok({ workspace: { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' }, role: 'viewer' }),
      );
      const user = userEvent.setup();
      renderApp(invitationUrl);

      await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));

      await screen.findByRole('heading', { name: 'Acme' });
      expect(screen.getByText('viewer')).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/invitations/accept')[0]?.body).toEqual({ token: TOKEN });
    });

    it('does not accept by itself just because the page was opened', async () => {
      api.loggedInAs();

      renderApp(invitationUrl);

      await screen.findByRole('button', { name: 'Accept invitation' });
      expect(api.callsTo('POST', '/api/invitations/accept')).toHaveLength(0);
    });

    it('tells someone logged in with a different email what is wrong', async () => {
      api.loggedInAs();
      api.on(
        'POST',
        '/api/invitations/accept',
        failure(403, 'FORBIDDEN', 'This invitation was sent to a different email address'),
      );
      const user = userEvent.setup();
      renderApp(invitationUrl);

      await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('different email address');
      expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeEnabled();
    });
  });
});
