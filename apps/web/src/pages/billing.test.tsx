import type { BillingInfo, Role } from '@app/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aUser, failure, installFakeApi, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const acme = { id: 'w1', name: 'Acme', slug: 'acme', plan: 'free' as const };

const free: BillingInfo = {
  plan: 'free',
  billingEnabled: true,
  manage: 'portal',
  subscription: null,
  limits: { projects: 3, members: 5, tasksPerProject: 100 },
  usage: { projects: 3, members: 2 },
};
const pro: BillingInfo = {
  plan: 'pro',
  billingEnabled: true,
  manage: 'portal',
  subscription: {
    status: 'active',
    currentPeriodEnd: '2027-02-01T00:00:00Z',
    cancelAtPeriodEnd: false,
  },
  limits: { projects: 50, members: 50, tasksPerProject: 5000 },
  usage: { projects: 3, members: 2 },
};

describe('billing page', () => {
  let api: FakeApi;
  const assign = vi.fn();

  beforeEach(() => {
    api = installFakeApi();
    assign.mockReset();
    vi.stubGlobal('location', { ...window.location, assign });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stub(role: Role, info: BillingInfo = free) {
    api.loggedInAs(aUser());
    api.on('GET', '/api/w/acme', ok({ workspace: { ...acme, plan: info.plan }, role }));
    api.on('GET', '/api/w/acme/billing', ok(info));
  }

  it('shows the Free plan with usage against the limits, and an upgrade button for the owner', async () => {
    stub('owner');
    renderApp('/w/acme/billing');
    expect(await screen.findByText('Free')).toBeInTheDocument();
    expect(screen.getByText(/Projects:/).textContent).toContain('3 of 3');
    expect(screen.getByText(/Projects:/).textContent).toContain('limit reached');
    expect(screen.getByText(/Members, including open invitations:/).textContent).toContain(
      '2 of 5',
    );
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage billing' })).not.toBeInTheDocument();
  });

  it('sends the owner to the payment page the server gives', async () => {
    stub('owner');
    api.on('POST', '/api/w/acme/billing/checkout', ok({ url: 'https://pay.example/c' }));
    renderApp('/w/acme/billing');
    await userEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://pay.example/c'));
  });

  it('shows why it failed and stays put when the payment page cannot be opened', async () => {
    stub('owner');
    api.on(
      'POST',
      '/api/w/acme/billing/checkout',
      failure(503, 'UNAVAILABLE', 'Billing is not set up on this server'),
    );
    renderApp('/w/acme/billing');
    await userEvent.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
    expect(await screen.findByText('Billing is not set up on this server')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeEnabled();
  });

  it('shows Pro with the renewal date and a way to manage payment', async () => {
    stub('owner', pro);
    api.on('POST', '/api/w/acme/billing/portal', ok({ url: 'https://pay.example/p' }));
    renderApp('/w/acme/billing');
    expect(await screen.findByText(/Renews on/)).toHaveTextContent('2027');
    expect(screen.queryByRole('button', { name: 'Upgrade to Pro' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Manage billing' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://pay.example/p'));
  });

  it('says when a cancelled plan runs out, and warns about a failed payment', async () => {
    stub('owner', {
      ...pro,
      subscription: {
        status: 'past_due',
        currentPeriodEnd: '2027-02-01T00:00:00Z',
        cancelAtPeriodEnd: true,
      },
    });
    renderApp('/w/acme/billing');
    expect(await screen.findByText(/Cancelled\. Pro stays until/)).toBeInTheDocument();
    expect(screen.getByText(/last payment failed/)).toBeInTheDocument();
  });

  describe('a provider with no portal (cancel here)', () => {
    const cancelPro: BillingInfo = { ...pro, manage: 'cancel' };

    it('has no Manage billing button, and cancels only after a confirmation', async () => {
      stub('owner', cancelPro);
      api.on('POST', '/api/w/acme/billing/cancel', { status: 204, body: undefined });
      renderApp('/w/acme/billing');
      expect(await screen.findByText(/Renews on/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Manage billing' })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
      expect(api.callsTo('POST', '/api/w/acme/billing/cancel')).toHaveLength(0);
      expect(
        screen.getByText(/Pro stays until the end of the period you paid for/),
      ).toBeInTheDocument();

      // Changed our mind
      await userEvent.click(screen.getByRole('button', { name: 'Keep Pro' }));
      expect(screen.getByRole('button', { name: 'Cancel subscription' })).toBeInTheDocument();

      api.on(
        'GET',
        '/api/w/acme/billing',
        ok({
          ...cancelPro,
          subscription: { ...cancelPro.subscription!, cancelAtPeriodEnd: true },
        }),
      );
      await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
      await userEvent.click(
        screen.getByRole('button', { name: 'Yes, cancel at the end of the period' }),
      );
      expect(await screen.findByText(/Cancelled\. Pro stays until/)).toBeInTheDocument();
      expect(api.callsTo('POST', '/api/w/acme/billing/cancel')).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Cancel subscription' })).not.toBeInTheDocument();
    });

    it('shows why cancelling failed and stays put', async () => {
      stub('owner', cancelPro);
      api.on(
        'POST',
        '/api/w/acme/billing/cancel',
        failure(409, 'CONFLICT', 'There is no active subscription to cancel'),
      );
      renderApp('/w/acme/billing');
      await userEvent.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
      await userEvent.click(
        screen.getByRole('button', { name: 'Yes, cancel at the end of the period' }),
      );
      expect(
        await screen.findByText('There is no active subscription to cancel'),
      ).toBeInTheDocument();
    });

    it('offers no cancel button to an admin', async () => {
      stub('admin', cancelPro);
      renderApp('/w/acme/billing');
      expect(await screen.findByText(/Renews on/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cancel subscription' })).not.toBeInTheDocument();
    });
  });

  it('lets an admin look but not change anything', async () => {
    stub('admin');
    renderApp('/w/acme/billing');
    expect(await screen.findByText('Free')).toBeInTheDocument();
    expect(screen.getByText('Only the workspace owner can change the plan.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade to Pro' })).not.toBeInTheDocument();
  });

  it.each(['member', 'viewer'] as const)(
    'tells a %s it is not for them, without asking for billing',
    async (role) => {
      api.loggedInAs(aUser());
      api.on('GET', '/api/w/acme', ok({ workspace: acme, role }));
      renderApp('/w/acme/billing');
      expect(
        await screen.findByText('Only owners and admins can see billing.'),
      ).toBeInTheDocument();
      expect(api.calls.some((c) => c.path.endsWith('/billing'))).toBe(false);
    },
  );

  it('explains when payments are not set up, with no buttons', async () => {
    stub('owner', { ...free, billingEnabled: false });
    renderApp('/w/acme/billing');
    expect(await screen.findByText(/Payments are not set up on this server/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade to Pro' })).not.toBeInTheDocument();
  });

  it('thanks the owner after paying, and says nothing was charged after cancelling', async () => {
    stub('owner');
    renderApp('/w/acme/billing?checkout=success');
    expect(await screen.findByText(/Your payment went through/)).toBeInTheDocument();
  });

  it('says nothing was charged when checkout was cancelled', async () => {
    stub('owner');
    renderApp('/w/acme/billing?checkout=cancelled');
    expect(await screen.findByText(/Nothing was charged/)).toBeInTheDocument();
  });

  it('shows a missing workspace as not found', async () => {
    api.loggedInAs(aUser());
    api.on('GET', '/api/w/acme', failure(404, 'NOT_FOUND', 'Not found'));
    renderApp('/w/acme/billing');
    expect(await screen.findByText('Workspace not found')).toBeInTheDocument();
  });
});
