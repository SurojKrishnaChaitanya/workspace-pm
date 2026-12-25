import { describe, expect, it } from 'vitest';
import { createTestAuth } from '../test/auth-helpers.js';
import { runWithTenant } from '../tenancy/context.js';
import {
  DEMO_PASSWORD,
  DEMO_PEOPLE,
  DEMO_WORKSPACE_SLUG,
  createCapturingMailer,
  seedDemoWorkspace,
} from './seed-data.js';

/** The seed uses the real services, so build them over the in-memory stores, like the route tests do. */
function setup() {
  const mailer = createCapturingMailer();
  const auth = createTestAuth({ mailer });
  return {
    auth,
    mailer,
    deps: {
      auth: auth.service,
      workspaces: auth.workspaces,
      invitations: auth.invitations,
      services: auth.tenantServices,
      mailer,
      now: () => new Date('2026-06-15T10:00:00Z'),
    },
  };
}

describe('seedDemoWorkspace', () => {
  it('creates the workspace, four people, labels, projects, tasks and comments', async () => {
    const { deps, auth } = setup();
    const result = await seedDemoWorkspace(deps);

    expect(result.slug).toBe(DEMO_WORKSPACE_SLUG);
    expect(result.labels).toBe(5);
    expect(result.tasks).toBeGreaterThanOrEqual(20);
    expect(result.comments).toBeGreaterThan(0);

    const members = await auth.workspaces.listMembers({
      userId: 'x',
      role: 'owner',
      workspace: { id: result.workspaceId, name: 'Demo' },
    });
    expect(members.map((m) => m.role).sort()).toEqual(['admin', 'member', 'owner', 'viewer']);
  });

  it('lets each demo person log in with the demo password', async () => {
    const { deps, auth } = setup();
    await seedDemoWorkspace(deps);

    for (const person of DEMO_PEOPLE) {
      const login = await auth.service.login({ email: person.email, password: DEMO_PASSWORD }, {});
      expect(login.user.email).toBe(person.email);
      expect(login.user.emailVerified).toBe(true);
    }
  });

  it('keeps one archived project and two active ones, with tasks in several columns', async () => {
    const { deps, auth } = setup();
    const result = await seedDemoWorkspace(deps);
    const owner = auth.service;
    const ownerId = (
      await owner.login({ email: DEMO_PEOPLE[0]!.email, password: DEMO_PASSWORD }, {})
    ).user.id;
    const actor = {
      userId: ownerId,
      role: 'owner' as const,
      workspace: { id: result.workspaceId, name: 'Demo' },
    };
    const context = { tenantId: result.workspaceId, userId: ownerId, role: 'owner' as const };

    const active = await runWithTenant(context, () =>
      auth.projects.list(actor, { archived: false }),
    );
    const archived = await runWithTenant(context, () =>
      auth.projects.list(actor, { archived: true }),
    );
    expect(active.map((p) => p.key)).toEqual(['WEB']);
    expect(archived.map((p) => p.key).sort()).toEqual(['API', 'OLD']);

    const web = active[0]!;
    expect(web.columns.map((c) => c.name)).toEqual(['To do', 'In progress', 'Done', 'Review']);
    const page = await runWithTenant(context, () =>
      auth.tasks.list(actor, web.id, { limit: 200 } as never),
    );
    const used = new Set(page.tasks.map((t) => t.columnId));
    expect(used.size).toBe(4);
  });

  it('refuses to seed twice into the same database (the demo accounts already exist)', async () => {
    const { deps } = setup();
    await seedDemoWorkspace(deps);
    await expect(seedDemoWorkspace(deps)).rejects.toThrow(/already exists/);
  });

  it('puts due dates relative to the day it runs, so the demo never goes stale', async () => {
    const { deps, auth } = setup();
    const result = await seedDemoWorkspace(deps);
    const ownerId = (
      await auth.service.login({ email: DEMO_PEOPLE[0]!.email, password: DEMO_PASSWORD }, {})
    ).user.id;
    const actor = {
      userId: ownerId,
      role: 'owner' as const,
      workspace: { id: result.workspaceId, name: 'Demo' },
    };
    const context = { tenantId: result.workspaceId, userId: ownerId, role: 'owner' as const };
    const [web] = await runWithTenant(context, () =>
      auth.projects.list(actor, { archived: false }),
    );
    const page = await runWithTenant(context, () =>
      auth.tasks.list(actor, web!.id, { limit: 200 } as never),
    );
    const dates = page.tasks.map((t) => t.dueDate).filter(Boolean);
    expect(dates).toContain('2026-06-16'); // tomorrow
    expect(dates).toContain('2026-06-13'); // overdue by two days
  });
});
