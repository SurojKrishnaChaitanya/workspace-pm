import type { ApiErrorBody, Label, LabelListResponse, LabelResponse } from '@app/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWithTenant } from '../tenancy/context.js';
import { setupWorkspace } from '../test/workspace-fixture.js';
import type { WorkspaceFixture } from '../test/workspace-fixture.js';

describe('labels', () => {
  let w: WorkspaceFixture;

  beforeEach(async () => {
    w = await setupWorkspace();
  });
  afterEach(async () => {
    await w.close();
  });

  const url = (slug = 'acme') => `/api/w/${slug}/labels`;
  const labelOf = async (res: Response) => ((await res.json()) as LabelResponse).label;
  const errorOf = async (res: Response) => ((await res.json()) as ApiErrorBody).error;
  const list = async (as = w.owner, slug = 'acme') =>
    ((await (await as.get(url(slug))).json()) as LabelListResponse).labels;
  async function add(name: string, color?: string, as = w.owner, slug = 'acme') {
    const res = await as.post(url(slug), color ? { name, color } : { name });
    expect(res.status, `creating ${name}`).toBe(201);
    return labelOf(res);
  }

  describe('creating', () => {
    it('creates a label with a colour, trimmed and in lower case', async () => {
      const res = await w.owner.post(url(), { name: '  Bug  ', color: ' #EF4444 ' });
      const label = await labelOf(res);

      expect(res.status).toBe(201);
      expect(label).toMatchObject({ name: 'Bug', color: '#ef4444' });
      expect(Object.keys(label).sort()).toEqual(['color', 'createdAt', 'id', 'name']);
    });

    it('gives a grey colour when none is chosen', async () => {
      expect((await add('Plain')).color).toBe('#6b7280');
    });

    it.each([
      ['no name', { color: '#ffffff' }],
      ['an empty name', { name: '  ' }],
      ['a name that is too long', { name: 'x'.repeat(31) }],
      ['a colour that is not hex', { name: 'A', color: 'red' }],
      ['a short hex colour', { name: 'A', color: '#fff' }],
      ['a colour with the wrong characters', { name: 'A', color: '#gggggg' }],
    ])('rejects %s', async (_label, body) => {
      expect((await w.owner.post(url(), body)).status).toBe(400);
      expect(await list()).toEqual([]);
    });

    it('refuses a second label with the same name, whatever the capitals, with 409', async () => {
      await add('Bug');

      for (const name of ['Bug', 'bug', 'BUG ']) {
        const res = await w.owner.post(url(), { name });
        expect(res.status).toBe(409);
        expect((await errorOf(res)).code).toBe('CONFLICT');
      }
      expect(await list()).toHaveLength(1);
    });

    it('allows the same name in another workspace', async () => {
      await add('Bug');
      const other = await w.userWith('other@example.com');
      await other.post('/api/workspaces', { name: 'Elsewhere' });

      expect((await other.post(url('elsewhere'), { name: 'Bug' })).status).toBe(201);
    });

    it('lets owners, admins and members create, and refuses viewers', async () => {
      expect((await w.people.admin.post(url(), { name: 'A' })).status).toBe(201);
      expect((await w.people.member.post(url(), { name: 'M' })).status).toBe(201);
      expect((await w.owner.post(url(), { name: 'O' })).status).toBe(201);
      expect((await w.people.viewer.post(url(), { name: 'V' })).status).toBe(403);
      expect(await list()).toHaveLength(3);
    });

    it('stops at 100 labels', async () => {
      const owner = w.id('owner@example.com');
      await runWithTenant({ tenantId: w.workspaceId, userId: owner, role: 'owner' }, async () => {
        for (let i = 0; i < 100; i++) {
          await w.auth.labelStore.create({
            name: `Label ${i}`,
            color: '#000000',
            createdBy: owner,
          });
        }
      });

      const res = await w.owner.post(url(), { name: 'One too many' });

      expect(res.status).toBe(409);
      expect((await errorOf(res)).message).toMatch(/at most 100/);
    });
  });

  describe('reading', () => {
    it('lets every role list labels, by name', async () => {
      await add('Zebra');
      await add('apple');
      await add('Mango');

      for (const client of [w.owner, ...Object.values(w.people)]) {
        expect((await list(client)).map((l) => l.name)).toEqual(['apple', 'Mango', 'Zebra']);
      }
    });

    it('shows only the labels of the workspace asked about', async () => {
      await add('Mine');
      const other = await w.userWith('other@example.com');
      await other.post('/api/workspaces', { name: 'Elsewhere' });
      await add('Theirs', undefined, other, 'elsewhere');

      expect((await list(w.owner)).map((l) => l.name)).toEqual(['Mine']);
      expect((await list(other, 'elsewhere')).map((l) => l.name)).toEqual(['Theirs']);
    });

    it('answers 404 (not 403) to someone outside the workspace', async () => {
      const outsider = await w.userWith('outsider@example.com');
      expect((await outsider.get(url())).status).toBe(404);
      expect((await outsider.post(url(), { name: 'X' })).status).toBe(404);
    });
  });

  describe('editing', () => {
    it('renames and recolours for owners and admins', async () => {
      const label = await add('Bug', '#ef4444');

      const renamed = await labelOf(
        await w.people.admin.patch(`${url()}/${label.id}`, { name: 'Defect' }),
      );
      expect(renamed).toMatchObject({ name: 'Defect', color: '#ef4444' });
      const recoloured = await labelOf(
        await w.owner.patch(`${url()}/${label.id}`, { color: '#00FF00' }),
      );
      expect(recoloured).toMatchObject({ name: 'Defect', color: '#00ff00', id: label.id });
    });

    it('refuses members and viewers', async () => {
      const label = await add('Bug');
      for (const role of ['member', 'viewer'] as const) {
        expect((await w.people[role].patch(`${url()}/${label.id}`, { name: 'No' })).status).toBe(
          403,
        );
        expect((await w.people[role].delete(`${url()}/${label.id}`)).status).toBe(403);
      }
      expect((await list())[0]?.name).toBe('Bug');
    });

    it('refuses a name another label has, and an empty or invalid change', async () => {
      await add('Bug');
      const feature = await add('Feature');
      const edit = (body: Record<string, unknown>) => w.owner.patch(`${url()}/${feature.id}`, body);

      expect((await edit({ name: 'bug' })).status).toBe(409);
      expect((await edit({})).status).toBe(400);
      expect((await edit({ color: 'blue' })).status).toBe(400);
      expect((await edit({ name: '' })).status).toBe(400);
      expect((await list()).map((l) => l.name)).toEqual(['Bug', 'Feature']);
    });

    it('answers 404 for an unknown label and for another workspace’s label', async () => {
      const label = await add('Mine');
      const stranger = await w.userWith('stranger@example.com');
      await stranger.post('/api/workspaces', { name: 'Elsewhere' });

      expect((await w.owner.patch(`${url()}/64b7f0c2a1b2c3d4e5f60718`, { name: 'X' })).status).toBe(
        404,
      );
      expect((await w.owner.patch(`${url()}/not-an-id`, { name: 'X' })).status).toBe(404);
      expect(
        (await stranger.patch(`${url('elsewhere')}/${label.id}`, { name: 'Hijacked' })).status,
      ).toBe(404);
      expect((await stranger.delete(`${url('elsewhere')}/${label.id}`)).status).toBe(404);
      expect((await list())[0]).toMatchObject({ name: 'Mine' });
    });
  });

  describe('deleting', () => {
    it('deletes a label for owners and admins, and its name can be used again', async () => {
      const bug = await add('Bug');
      const feature = await add('Feature');

      expect((await w.people.admin.delete(`${url()}/${bug.id}`)).status).toBe(204);
      expect((await w.owner.delete(`${url()}/${feature.id}`)).status).toBe(204);
      expect(await list()).toEqual([]);
      expect((await w.owner.post(url(), { name: 'Bug' })).status).toBe(201);
    });

    it('answers 404 once it is gone', async () => {
      const label = await add('Bug');
      await w.owner.delete(`${url()}/${label.id}`);
      expect((await w.owner.delete(`${url()}/${label.id}`)).status).toBe(404);
    });
  });

  it('keeps labels typed as Label in the shared package', async () => {
    const label: Label = await add('Typed');
    expect(label.name).toBe('Typed');
  });
});
