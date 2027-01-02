import { PLAN_NAMES, can } from '@app/shared';
import type { BillingInfo, WorkspaceMembership } from '@app/shared';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { billingApi } from '../api/collab-endpoints';
import { workspaceApi } from '../api/endpoints';
import { Notice } from '../components/Notice';
import { Spinner } from '../components/Spinner';
import { useLiveVersion } from '../live/useLive';

const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'long' });

type Loaded =
  | { slug: string; status: 'ready'; workspace: WorkspaceMembership; info: BillingInfo }
  | { slug: string; status: 'missing' }
  | { slug: string; status: 'denied'; workspace: WorkspaceMembership }
  | { slug: string; status: 'failed'; message: string };

function Usage({ label, used, limit }: { label: string; used: number; limit: number }) {
  const full = used >= limit;
  return (
    <li>
      {label}:{' '}
      <strong>
        {used} of {limit}
      </strong>
      {full ? <span className="muted"> (limit reached)</span> : null}
    </li>
  );
}

/** The workspace's plan, what it uses, and (for the owner) the way to upgrade or manage payment. */
export function BillingPage() {
  const { slug = '' } = useParams();
  const [search] = useSearchParams();
  const outcome = search.get('checkout');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [reloads, setReloads] = useState(0);
  // The payment provider tells the server, the server tells us: refresh when the plan changes
  const liveVersion = useLiveVersion(
    slug,
    (c) => c.resource === 'workspace' || c.resource === 'all',
  );

  useEffect(() => {
    let cancelled = false;
    workspaceApi
      .get(slug)
      .then(async (workspace): Promise<Loaded> => {
        if (!can(workspace.role, 'billing.view')) return { slug, status: 'denied', workspace };
        return { slug, status: 'ready', workspace, info: await billingApi.get(slug) };
      })
      .catch((failure: unknown): Loaded => {
        if (failure instanceof ApiError && failure.status === 404)
          return { slug, status: 'missing' };
        return { slug, status: 'failed', message: messageOf(failure) };
      })
      .then((result) => {
        if (!cancelled) setLoaded(result);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, liveVersion, reloads]);

  async function go(open: () => Promise<{ url: string }>) {
    setBusy(true);
    setError(null);
    try {
      const { url } = await open();
      // Leaves our app for the provider's own page
      window.location.assign(url);
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  }

  async function cancelSubscription() {
    setBusy(true);
    setError(null);
    try {
      await billingApi.cancel(slug);
      setConfirmingCancel(false);
      setReloads((n) => n + 1);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  if (loaded?.slug !== slug) return <Spinner label="Loading billing" />;
  if (loaded.status === 'missing') {
    return (
      <>
        <h1>Workspace not found</h1>
        <p className="muted">It may not exist, or you may not be a member of it.</p>
        <Link to="/">Back to your workspaces</Link>
      </>
    );
  }
  if (loaded.status === 'failed') return <Notice tone="error">{loaded.message}</Notice>;

  const crumbs = (name: string) => (
    <p className="crumbs">
      <Link to="/">Workspaces</Link> / <Link to={`/w/${slug}`}>{name}</Link> / Plan and billing
    </p>
  );

  if (loaded.status === 'denied') {
    return (
      <>
        {crumbs(loaded.workspace.workspace.name)}
        <h1>Plan and billing</h1>
        <Notice tone="error">Only owners and admins can see billing.</Notice>
      </>
    );
  }

  const { workspace, info } = loaded;
  const isOwner = can(workspace.role, 'billing.manage');
  const pro = info.plan === 'pro';
  const sub = info.subscription;

  return (
    <>
      {crumbs(workspace.workspace.name)}
      <h1>Plan and billing</h1>

      {outcome === 'success' ? (
        <Notice tone="success">
          Thank you! Your payment went through. The plan updates in a moment.
        </Notice>
      ) : null}
      {outcome === 'cancelled' ? (
        <Notice tone="info">Checkout was cancelled. Nothing was charged.</Notice>
      ) : null}
      {error ? <Notice tone="error">{error}</Notice> : null}
      {!info.billingEnabled ? (
        <Notice tone="info">
          Payments are not set up on this server, so every workspace stays on the Free plan.
        </Notice>
      ) : null}

      <section className="card card-inline">
        <h2>
          Current plan: <span className="role-badge">{PLAN_NAMES[info.plan]}</span>
        </h2>
        {sub && pro ? (
          <p>
            {sub.cancelAtPeriodEnd
              ? `Cancelled. Pro stays until ${sub.currentPeriodEnd ? day(sub.currentPeriodEnd) : 'the end of the paid period'}.`
              : sub.currentPeriodEnd
                ? `Renews on ${day(sub.currentPeriodEnd)}.`
                : 'Active.'}
            {sub.status === 'past_due' ? ' The last payment failed: please update your card.' : ''}
          </p>
        ) : null}

        <h3>Usage</h3>
        <ul>
          <Usage label="Projects" used={info.usage.projects} limit={info.limits.projects} />
          <Usage
            label="Members, including open invitations"
            used={info.usage.members}
            limit={info.limits.members}
          />
          <li>
            Tasks per project: up to <strong>{info.limits.tasksPerProject}</strong>
          </li>
        </ul>

        {info.billingEnabled && isOwner ? (
          <p>
            {!pro ? (
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => void go(() => billingApi.checkout(slug))}
              >
                {busy ? 'Opening…' : 'Upgrade to Pro'}
              </button>
            ) : null}
            {sub && info.manage === 'portal' ? (
              <>
                {' '}
                <button
                  className="button"
                  type="button"
                  disabled={busy}
                  onClick={() => void go(() => billingApi.portal(slug))}
                >
                  Manage billing
                </button>
              </>
            ) : null}
            {sub && info.manage === 'cancel' && pro && !sub.cancelAtPeriodEnd ? (
              confirmingCancel ? (
                <>
                  <span> Pro stays until the end of the period you paid for. </span>
                  <button
                    className="button"
                    type="button"
                    disabled={busy}
                    onClick={() => void cancelSubscription()}
                  >
                    {busy ? 'Cancelling…' : 'Yes, cancel at the end of the period'}
                  </button>{' '}
                  <button
                    className="button button-outline"
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmingCancel(false)}
                  >
                    Keep Pro
                  </button>
                </>
              ) : (
                <button
                  className="button button-outline"
                  type="button"
                  onClick={() => setConfirmingCancel(true)}
                >
                  Cancel subscription
                </button>
              )
            ) : null}
          </p>
        ) : null}
        {info.billingEnabled && !isOwner ? (
          <p className="muted">Only the workspace owner can change the plan.</p>
        ) : null}
        {!pro && sub === null && info.billingEnabled && isOwner ? (
          <p className="muted">
            You pay on the payment provider's own page; we never see your card.
          </p>
        ) : null}
      </section>
    </>
  );
}
