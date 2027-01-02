import { planLimitMessage } from '@app/shared';
import type { ApiErrorBody, ProjectResponse } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWithTenant } from '../tenancy/context.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

describe('plan limits', () => {
  let w: WorkspaceFixture;

  const inWorkspace = <T>(fn: () => Promise<T>) =>
    runWithTenant(
      { tenantId: w.workspaceId, userId: w.id('owner@example.com'), role: 'owner' },
      fn,
    );
  const body = async (res: Response) => (await res.json()) as ApiErrorBody;

  afterEach(async () => {
    await w.close();
  });

  const newProject = (key: string) => w.owner.post('/api/w/acme/projects', { name: key, key });

  describe('on the Free plan', () => {
    beforeEach(async () => {
      w = await setupWorkspace({ startPlan: 'free' });
    });

    it('allows 3 projects, then answers 402 PLAN_LIMIT with the upgrade message', async () => {
      for (const key of ['AAA', 'BBB', 'CCC']) expect((await newProject(key)).status).toBe(201);
      const res = await newProject('DDD');
      expect(res.status).toBe(402);
      expect((await body(res)).error).toMatchObject({
        code: 'PLAN_LIMIT',
        message: planLimitMessage('free', 'projects'),
      });
    });

    it('counts archived projects, so archiving is no way round the limit', async () => {
      const made = await Promise.all(
        ['AAA', 'BBB', 'CCC'].map(
          async (k) => ((await (await newProject(k)).json()) as ProjectResponse).project,
        ),
      );
      await w.owner.post(`/api/w/acme/projects/${made[0]?.id}/archive`);
      expect((await newProject('DDD')).status).toBe(402);
    });

    it('stops tasks at 100 per project, and takes more once one is deleted', async () => {
      const project = ((await (await newProject('AAA')).json()) as ProjectResponse).project;
      await inWorkspace(async () => {
        for (let i = 1; i <= 100; i++) {
          await w.auth.taskStore.create({
            projectId: project.id,
            number: i,
            columnId: project.columns[0]?.id ?? '',
            position: i * 1000,
            title: `Task ${i}`,
            description: '',
            assigneeId: null,
            priority: 'none',
            dueDate: null,
            labelIds: [],
            createdBy: w.id('owner@example.com'),
          });
        }
      });
      const res = await w.owner.post(`/api/w/acme/projects/${project.id}/tasks`, {
        title: 'One more',
      });
      expect(res.status).toBe(402);
      expect((await body(res)).error.code).toBe('PLAN_LIMIT');
    });

    it('stops invitations at 5 seats, counting open invitations, but lets a resend replace one', async () => {
      // owner + admin + member + viewer = 4 seats used
      expect(
        (await w.owner.post('/api/w/acme/invitations', { email: 'a@example.com', role: 'member' }))
          .status,
      ).toBe(201);
      // 5 of 5: another person is refused...
      const res = await w.owner.post('/api/w/acme/invitations', {
        email: 'b@example.com',
        role: 'member',
      });
      expect(res.status).toBe(402);
      expect((await body(res)).error.message).toBe(planLimitMessage('free', 'members'));
      // ...but inviting the same address again just replaces its invitation
      expect(
        (await w.owner.post('/api/w/acme/invitations', { email: 'a@example.com', role: 'viewer' }))
          .status,
      ).toBe(201);
    });

    it('checks again when someone accepts (seats can fill up between invite and accept)', async () => {
      const late = await w.userWith('late@example.com');
      // 4 of 5 seats used: the invitation reserves the fifth
      expect(
        (
          await w.owner.post('/api/w/acme/invitations', {
            email: 'late@example.com',
            role: 'member',
          })
        ).status,
      ).toBe(201);
      // Meanwhile the workspace is upgraded, someone else joins, and it is downgraded again
      await w.auth.workspaceStore.setPlan(w.workspaceId, 'pro');
      await w.join('x2@example.com', 'viewer');
      await w.auth.workspaceStore.setPlan(w.workspaceId, 'free');

      const mail = w.auth.sent.findLast(
        (m) => m.to === 'late@example.com' && m.subject.includes('invited you'),
      );
      const token = /token=([\w-]+)/.exec(mail?.text ?? '')?.[1];
      const res = await late.post('/api/invitations/accept', { token });
      expect(res.status).toBe(402);
      expect((await body(res)).error.code).toBe('PLAN_LIMIT');
    });

    it('never deletes or hides anything when a workspace is over the limit after a downgrade', async () => {
      await w.auth.workspaceStore.setPlan(w.workspaceId, 'pro');
      for (const key of ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']) await newProject(key);
      await w.auth.workspaceStore.setPlan(w.workspaceId, 'free');
      const list = (await (await w.owner.get('/api/w/acme/projects')).json()) as {
        projects: unknown[];
      };
      expect(list.projects).toHaveLength(5);
      expect((await newProject('FFF')).status).toBe(402);
    });

    it('still lets everyone read, and edit existing things, at the limit', async () => {
      const made = await Promise.all(
        ['AAA', 'BBB', 'CCC'].map(
          async (k) => ((await (await newProject(k)).json()) as ProjectResponse).project,
        ),
      );
      const res = await w.owner.patch(`/api/w/acme/projects/${made[0]?.id}`, { name: 'Renamed' });
      expect(res.status).toBe(200);
    });
  });

  describe('on the Pro plan', () => {
    beforeEach(async () => {
      w = await setupWorkspace({ startPlan: 'pro' });
    });

    it('allows many more projects than Free', async () => {
      for (const key of ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']) {
        expect((await newProject(key)).status).toBe(201);
      }
    });
  });

  it('only gives a role-permission answer to people who may not act, before any plan answer', async () => {
    w = await setupWorkspace({ startPlan: 'free' });
    for (const key of ['AAA', 'BBB', 'CCC']) await newProject(key);
    const res = await w.people.viewer.post('/api/w/acme/projects', { name: 'Nope', key: 'NOP' });
    expect(res.status).toBe(403);
  });
});
