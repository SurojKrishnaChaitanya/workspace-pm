/**
 * PLANS. What each plan allows lives in this one table, and both the API (which enforces it) and
 * the web app (which shows it) read it. To change a limit, change it here and in plans.test.ts.
 *
 * These are the limits people pay to lift. The "safety" limits in limits.ts (50 projects, 5000
 * tasks per project, 500 comments per task) apply to every plan on top of these.
 */
export const PLANS = ['free', 'pro'] as const;
export type Plan = (typeof PLANS)[number];

export const PLAN_NAMES: Record<Plan, string> = { free: 'Free', pro: 'Pro' };

export interface PlanLimits {
  /** Active and archived projects together (the same way the safety limit counts) */
  projects: number;
  /** People in the workspace, plus invitations still waiting to be accepted */
  members: number;
  /** Tasks in one project */
  tasksPerProject: number;
}

export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  free: { projects: 3, members: 5, tasksPerProject: 100 },
  pro: { projects: 50, members: 50, tasksPerProject: 5000 },
};

export type LimitedResource = keyof PlanLimits;

/** How to say what ran out: "projects", "members", "tasks in a project". */
export const RESOURCE_NAMES: Record<LimitedResource, string> = {
  projects: 'projects',
  members: 'members (invitations included)',
  tasksPerProject: 'tasks in a project',
};

export const planLimit = (plan: Plan, resource: LimitedResource): number =>
  PLAN_LIMITS[plan][resource];

/** The words for "you are at the limit of your plan", used by the API and shown as they are. */
export function planLimitMessage(plan: Plan, resource: LimitedResource): string {
  const limit = planLimit(plan, resource);
  const base = `The ${PLAN_NAMES[plan]} plan allows up to ${limit} ${RESOURCE_NAMES[resource]}.`;
  return plan === 'free' ? `${base} Upgrade to Pro to add more.` : base;
}

/** What Stripe calls the states of a subscription. */
export const SUBSCRIPTION_STATUSES = [
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'canceled',
  'incomplete',
  'incomplete_expired',
  'paused',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * Which plan a subscription in this state pays for. A payment that is late ("past_due") keeps
 * Pro while Stripe retries the card: cutting people off on the first failed charge would be
 * unkind. Once Stripe gives up the subscription becomes "unpaid" or "canceled" and the
 * workspace goes back to Free (nothing is deleted; it just cannot grow past Free limits).
 */
export function planForStatus(status: SubscriptionStatus | null): Plan {
  return status === 'active' || status === 'trialing' || status === 'past_due' ? 'pro' : 'free';
}

export interface BillingInfo {
  plan: Plan;
  /** False when the server has no payment keys: the page then explains and offers no buttons */
  billingEnabled: boolean;
  /**
   * How the owner manages an existing subscription: a provider-hosted page ("portal"), a cancel
   * button in our own page ("cancel"), or not at all.
   */
  manage: 'portal' | 'cancel' | 'none';
  subscription: {
    status: SubscriptionStatus;
    /** When the current paid period ends (and the next payment is due), ISO date */
    currentPeriodEnd: string | null;
    /** Cancelled, but paid up until currentPeriodEnd */
    cancelAtPeriodEnd: boolean;
  } | null;
  limits: PlanLimits;
  usage: { projects: number; members: number };
}

export interface BillingUrlResponse {
  /** Where to send the browser: Stripe's own pages */
  url: string;
}
