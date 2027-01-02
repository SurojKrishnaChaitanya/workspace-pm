import { can, planForStatus, planLimit } from '@app/shared';
import type { BillingInfo, BillingUrlResponse, Plan } from '@app/shared';
import type { AuthService } from '../auth/auth.service.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthenticatedError,
} from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import type { RealtimeBus } from '../realtime/bus.js';
import type { Actor } from '../workspaces/actor.js';
import type { InvitationStore } from '../workspaces/invitation-store.js';
import type { WorkspaceStore } from '../workspaces/store.js';
import type { ProjectStore } from '../projects/store.js';
import { InvalidWebhookError } from './provider.js';
import type { BillingProvider } from './provider.js';
import type { BillingStore } from './store.js';

export interface BillingServiceDeps {
  store: BillingStore;
  /** Absent when the server has no payment keys: billing is then off, the app stays on Free */
  provider: BillingProvider | null;
  workspaces: Pick<WorkspaceStore, 'findById' | 'setPlan' | 'listMembers'>;
  /** Workspace-scoped: only used inside a request, where the workspace is known */
  projects: Pick<ProjectStore, 'list'>;
  invitations: Pick<InvitationStore, 'listPending'>;
  auth: Pick<AuthService, 'getUser'>;
  bus: Pick<RealtimeBus, 'publish'>;
  logger: Pick<Logger, 'info' | 'warn'>;
  env: { CLIENT_URL: string };
  now?: () => Date;
}

export type BillingService = ReturnType<typeof createBillingService>;

export type WebhookResult = 'processed' | 'duplicate' | 'ignored';

export function createBillingService({
  store,
  provider,
  workspaces,
  projects,
  invitations,
  auth,
  bus,
  logger,
  env,
  now = () => new Date(),
}: BillingServiceDeps) {
  const requireProvider = () => {
    if (!provider) throw new ServiceUnavailableError('Billing is not set up on this server');
    return provider;
  };

  const billingUrl = (slug: string, outcome?: 'success' | 'cancelled') => {
    const url = new URL(`/w/${encodeURIComponent(slug)}/billing`, env.CLIENT_URL);
    if (outcome) url.searchParams.set('checkout', outcome);
    return url.toString();
  };

  async function loadWorkspace(actor: Actor) {
    const workspace = await workspaces.findById(actor.workspace.id);
    if (!workspace) throw new NotFoundError('Workspace not found');
    return workspace;
  }

  /** Makes the workspace's plan follow its subscription, and tells anyone watching if it moved. */
  async function syncPlan(workspaceId: string, plan: Plan, force = false): Promise<boolean> {
    const before = await workspaces.findById(workspaceId);
    if (!before) return false;
    if (before.plan !== plan) await workspaces.setPlan(workspaceId, plan);
    if (before.plan !== plan || force) bus.publish(workspaceId, { resource: 'workspace' });
    return true;
  }

  return {
    enabled: provider !== null,

    /** The billing page's data: plan, subscription, limits and what is used. */
    async info(actor: Actor): Promise<BillingInfo> {
      if (!can(actor.role, 'billing.view')) throw new ForbiddenError();
      const workspace = await loadWorkspace(actor);
      const [record, active, archived, members, pending] = await Promise.all([
        store.get(workspace.id),
        projects.list({ archived: false }),
        projects.list({ archived: true }),
        workspaces.listMembers(workspace.id),
        invitations.listPending(workspace.id, now()),
      ]);
      return {
        plan: workspace.plan,
        billingEnabled: provider !== null,
        manage: provider ? provider.manage : 'none',
        subscription:
          record && record.subscriptionId && record.status
            ? {
                status: record.status,
                currentPeriodEnd: record.currentPeriodEnd
                  ? record.currentPeriodEnd.toISOString()
                  : null,
                cancelAtPeriodEnd: record.cancelAtPeriodEnd,
              }
            : null,
        limits: {
          projects: planLimit(workspace.plan, 'projects'),
          members: planLimit(workspace.plan, 'members'),
          tasksPerProject: planLimit(workspace.plan, 'tasksPerProject'),
        },
        // Open invitations hold a seat, so they count as members here
        usage: {
          projects: active.length + archived.length,
          members: members.length + pending.length,
        },
      };
    },

    /** Where the owner goes to pay. */
    async startCheckout(actor: Actor): Promise<BillingUrlResponse> {
      if (!can(actor.role, 'billing.manage')) throw new ForbiddenError();
      const payments = requireProvider();
      const workspace = await loadWorkspace(actor);
      if (workspace.plan === 'pro') {
        throw new ConflictError('This workspace is already on the Pro plan');
      }
      const owner = await auth.getUser(actor.userId);
      if (!owner) throw new UnauthenticatedError();
      const record = await store.get(workspace.id);
      return payments.createCheckout({
        workspaceId: workspace.id,
        customerId: record?.customerId ?? null,
        customerEmail: owner.email,
        successUrl: billingUrl(workspace.slug, 'success'),
        cancelUrl: billingUrl(workspace.slug, 'cancelled'),
      });
    },

    /** Where the owner changes card, reads invoices or cancels. */
    async openPortal(actor: Actor): Promise<BillingUrlResponse> {
      if (!can(actor.role, 'billing.manage')) throw new ForbiddenError();
      const payments = requireProvider();
      if (!payments.createPortal) {
        throw new ConflictError(
          'This payment provider has no billing portal. Use Cancel subscription',
        );
      }
      const workspace = await loadWorkspace(actor);
      const record = await store.get(workspace.id);
      if (!record?.customerId) {
        throw new ConflictError('This workspace has no billing account yet. Upgrade first');
      }
      return payments.createPortal({
        customerId: record.customerId,
        returnUrl: billingUrl(workspace.slug),
      });
    },

    /** For providers with no portal: ends the subscription when the paid period runs out. */
    async cancel(actor: Actor): Promise<void> {
      if (!can(actor.role, 'billing.manage')) throw new ForbiddenError();
      const payments = requireProvider();
      if (!payments.cancelSubscription) {
        throw new ConflictError('This payment provider is managed in its own portal');
      }
      const workspace = await loadWorkspace(actor);
      const record = await store.get(workspace.id);
      if (!record?.subscriptionId || planForStatus(record.status) !== 'pro') {
        throw new ConflictError('There is no active subscription to cancel');
      }
      const snapshot = await payments.cancelSubscription({ subscriptionId: record.subscriptionId });
      // Keep the event clock where it is: a webhook sent a moment ago must still be applied after this
      const { record: updated } = await store.applySubscription(
        workspace.id,
        snapshot,
        record.lastEventAt ?? now(),
      );
      await syncPlan(workspace.id, planForStatus(updated.status), true);
    },

    /**
     * A webhook from the payment provider, exactly as received. Genuine and new: apply it.
     * Throws BadRequestError for a forgery. Any other error means "not done": the route answers
     * 500 so the provider sends it again. Nothing from the body is ever logged (it holds
     * customer details); only ids and the outcome.
     */
    async handleWebhook(rawBody: Buffer, signature: string | undefined): Promise<WebhookResult> {
      const payments = requireProvider();
      let event;
      try {
        event = payments.parseWebhook(rawBody, signature);
      } catch (err) {
        if (err instanceof InvalidWebhookError) throw new BadRequestError('Invalid webhook');
        throw err;
      }

      if (await store.wasProcessed(event.id)) return 'duplicate';

      let result: WebhookResult = 'ignored';
      if (event.type === 'checkout_completed') {
        if (await workspaces.findById(event.workspaceId)) {
          const record = await store.recordCheckout(event.workspaceId, {
            customerId: event.customerId,
            subscriptionId: event.subscriptionId,
          });
          await syncPlan(event.workspaceId, planForStatus(record.status ?? 'canceled'), true);
          result = 'processed';
        } else {
          logger.warn({ eventId: event.id }, 'billing webhook for an unknown workspace, ignored');
        }
      } else if (event.type === 'subscription_changed') {
        const workspaceId =
          event.workspaceId ??
          (event.customerId ? await store.findWorkspaceIdByCustomer(event.customerId) : null);
        if (workspaceId && (await workspaces.findById(workspaceId))) {
          const { applied, record } = await store.applySubscription(
            workspaceId,
            {
              customerId: event.customerId,
              subscriptionId: event.subscriptionId,
              status: event.status,
              currentPeriodEnd: event.currentPeriodEnd,
              cancelAtPeriodEnd: event.cancelAtPeriodEnd,
            },
            event.createdAt,
          );
          // Even a stale event leaves the plan matching the newest news we hold
          await syncPlan(workspaceId, planForStatus(record.status ?? 'canceled'), applied);
          result = 'processed';
        } else {
          logger.warn({ eventId: event.id }, 'billing webhook for an unknown workspace, ignored');
        }
      }

      // Marked only after the work succeeded: a failure above means the provider retries
      await store.markProcessed(event.id);
      logger.info({ eventId: event.id, type: event.type, result }, 'billing webhook handled');
      return result;
    },
  };
}
