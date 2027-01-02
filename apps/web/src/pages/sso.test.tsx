import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failure, installFakeApi, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

describe('Continue with Google', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
    api.anonymous();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['/login', '/signup'])(
    'shows the button on %s when the server offers Google',
    async (path) => {
      api.on('GET', '/api/auth/sso/providers', ok({ google: true }));
      renderApp(path);
      const link = await screen.findByRole('link', { name: 'Continue with Google' });
      // A real link, so the browser itself does the redirects
      expect(link).toHaveAttribute('href', '/api/auth/sso/google/start');
    },
  );

  it('shows no button when Google is not set up', async () => {
    renderApp('/login');
    await screen.findByRole('button', { name: 'Log in' });
    await waitFor(() => expect(api.callsTo('GET', '/api/auth/sso/providers')).toHaveLength(1));
    expect(screen.queryByRole('link', { name: 'Continue with Google' })).not.toBeInTheDocument();
  });

  it('still works, without the button, when the provider list cannot be loaded', async () => {
    api.on('GET', '/api/auth/sso/providers', failure(500, 'INTERNAL_ERROR', 'x'));
    renderApp('/login');
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Continue with Google' })).not.toBeInTheDocument();
  });

  it.each([
    ['cancelled', /was cancelled/],
    ['email_not_verified', /not verified/],
    ['unverified_account', /never verified/],
    ['unavailable', /not available/],
    ['failed', /did not work/],
    ['something-unknown', /did not work/],
  ])('explains ?sso_error=%s', async (code, text) => {
    renderApp(`/login?sso_error=${code}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('shows no error when there is none', async () => {
    renderApp('/login');
    await screen.findByRole('button', { name: 'Log in' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
