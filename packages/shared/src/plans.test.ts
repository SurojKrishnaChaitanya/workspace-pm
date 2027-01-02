import { describe, expect, it } from 'vitest';
import { MAX_PROJECTS_PER_WORKSPACE, MAX_TASKS_PER_PROJECT } from './limits.js';
import {
  PLANS,
  PLAN_LIMITS,
  SUBSCRIPTION_STATUSES,
  planForStatus,
  planLimit,
  planLimitMessage,
} from './plans.js';

describe('plan limits', () => {
  it('spells the whole table out, so a limit never changes by accident', () => {
    expect(PLAN_LIMITS).toEqual({
      free: { projects: 3, members: 5, tasksPerProject: 100 },
      pro: { projects: 50, members: 50, tasksPerProject: 5000 },
    });
    expect(PLANS).toEqual(['free', 'pro']);
  });

  it('never lets a plan promise more than the safety limits allow', () => {
    for (const plan of PLANS) {
      expect(planLimit(plan, 'projects')).toBeLessThanOrEqual(MAX_PROJECTS_PER_WORKSPACE);
      expect(planLimit(plan, 'tasksPerProject')).toBeLessThanOrEqual(MAX_TASKS_PER_PROJECT);
    }
  });

  it('gives Pro at least everything Free has', () => {
    for (const key of Object.keys(PLAN_LIMITS.free) as Array<keyof typeof PLAN_LIMITS.free>) {
      expect(PLAN_LIMITS.pro[key]).toBeGreaterThanOrEqual(PLAN_LIMITS.free[key]);
    }
  });

  it('explains a Free limit with the way out, and a Pro limit without it', () => {
    expect(planLimitMessage('free', 'projects')).toBe(
      'The Free plan allows up to 3 projects. Upgrade to Pro to add more.',
    );
    expect(planLimitMessage('pro', 'members')).toBe(
      'The Pro plan allows up to 50 members (invitations included).',
    );
  });
});

describe('planForStatus', () => {
  it('pays for Pro while a subscription is running, including a late payment being retried', () => {
    expect(planForStatus('active')).toBe('pro');
    expect(planForStatus('trialing')).toBe('pro');
    expect(planForStatus('past_due')).toBe('pro');
  });

  it('goes back to Free for every other state, and when there is no subscription', () => {
    for (const status of [
      'unpaid',
      'canceled',
      'incomplete',
      'incomplete_expired',
      'paused',
    ] as const) {
      expect(planForStatus(status), status).toBe('free');
    }
    expect(planForStatus(null)).toBe('free');
  });

  it('knows every status it lists', () => {
    for (const status of SUBSCRIPTION_STATUSES)
      expect(['free', 'pro']).toContain(planForStatus(status));
  });
});
