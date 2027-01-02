import { describe, expect, it, vi } from 'vitest';
import { ForbiddenError } from '../lib/errors.js';
import { createMemoryAuditStore } from '../test/memory-audit-store.js';
import { runWithTenant } from '../tenancy/context.js';
import type { Actor } from '../workspaces/actor.js';
import { createAuditService, sanitizeDetails } from './service.js';

const actor = (role: Actor['role'] = 'owner', workspaceId = 'a'.repeat(24)): Actor => ({
  userId: 'b'.repeat(24),
  role,
  workspace: { id: workspaceId, name: 'Acme' },
});

function setup() {
  const store = createMemoryAuditStore();
  const logger = { error: vi.fn() };
  const audit = createAuditService({ store, logger });
  const read = (a: Actor) =>
    runWithTenant({ tenantId: a.workspace.id, userId: a.userId, role: a.role }, () =>
      store.list({ limit: 50 }),
    );
  return { store, logger, audit, read };
}

describe('sanitizeDetails', () => {
  it('keeps at most 10 facts and cuts long text', () => {
    const many = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(sanitizeDetails(many))).toHaveLength(10);
    const long = sanitizeDetails({ text: 'x'.repeat(500) });
    expect((long.text as string).length).toBe(200);
    expect(long.text as string).toMatch(/…$/);
  });

  it('leaves numbers, booleans, null and short text alone', () => {
    const details = { a: 1, b: true, c: null, d: 'short' };
    expect(sanitizeDetails(details)).toEqual(details);
    expect(sanitizeDetails()).toEqual({});
  });
});

describe('AuditService.record', () => {
  it('writes the event into the actor’s own workspace, with no request context needed', async () => {
    const { audit, read } = setup();
    const a = actor('admin');
    await audit.record(a, {
      action: 'project.created',
      target: { type: 'project', id: 'p1', label: 'Website' },
      details: { columns: 3 },
    });
    const { events } = await read(a);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'project.created',
      actorId: a.userId,
      actorRole: 'admin',
      target: { type: 'project', id: 'p1', label: 'Website' },
      details: { columns: 3 },
    });
    expect(await read(actor('owner', 'c'.repeat(24)))).toEqual({ events: [], nextCursor: null });
  });

  it('cuts long labels', async () => {
    const { audit, read } = setup();
    await audit.record(actor(), {
      action: 'label.created',
      target: { type: 'label', id: 'l', label: 'x'.repeat(400) },
    });
    expect((await read(actor())).events[0]?.target.label?.length).toBe(200);
  });

  it('never throws when the store fails, and logs what was lost', async () => {
    const { store, logger, audit } = setup();
    store.append = () => Promise.reject(new Error('database down'));
    await expect(
      audit.record(actor(), {
        action: 'task.deleted',
        target: { type: 'task', id: 't1', label: 'Fix' },
      }),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(1);
    const [fields] = logger.error.mock.calls[0] as [Record<string, unknown>];
    expect(fields).toMatchObject({
      err: 'database down',
      lostAuditEvent: { action: 'task.deleted', target: { type: 'task', id: 't1' } },
    });
  });
});

describe('AuditService.list', () => {
  it.each(['owner', 'admin'] as const)('lets %s read', async (role) => {
    const { audit } = setup();
    await runWithTenant({ tenantId: 'a'.repeat(24), userId: 'b'.repeat(24), role }, async () => {
      await expect(audit.list(actor(role), { limit: 10 })).resolves.toEqual({
        events: [],
        nextCursor: null,
      });
    });
  });

  it.each(['member', 'viewer'] as const)('refuses %s', async (role) => {
    const { audit } = setup();
    await expect(audit.list(actor(role), { limit: 10 })).rejects.toBeInstanceOf(ForbiddenError);
  });
});
