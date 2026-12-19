import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { TenantContextError, getContext, requireTenant, runWithTenant } from './context.js';
import { runAsSystem } from './system.js';

const member = (tenantId: string) => ({ tenantId, userId: 'user-1', role: 'member' as const });

describe('tenant context', () => {
  it('is empty outside a request', () => {
    expect(getContext()).toBeUndefined();
  });

  it('is available inside runWithTenant, including after awaits', async () => {
    await runWithTenant(member('tenant-a'), async () => {
      expect(requireTenant().tenantId).toBe('tenant-a');
      await sleep(5);
      expect(requireTenant().tenantId).toBe('tenant-a');
      await Promise.resolve();
      expect(getContext()).toMatchObject({ kind: 'tenant', userId: 'user-1', role: 'member' });
    });
  });

  it('is gone again once the work is finished', async () => {
    await runWithTenant(member('tenant-a'), () => sleep(1));

    expect(getContext()).toBeUndefined();
  });

  it('keeps simultaneous requests completely separate', async () => {
    const seen: string[] = [];
    const work = (tenantId: string, delay: number) =>
      runWithTenant(member(tenantId), async () => {
        await sleep(delay);
        seen.push(`${tenantId}:${requireTenant().tenantId}`);
        await sleep(delay);
        seen.push(`${tenantId}:${requireTenant().tenantId}`);
      });

    await Promise.all([work('a', 8), work('b', 3), work('c', 1)]);

    for (const entry of seen) {
      const [expected, actual] = entry.split(':');
      expect(actual).toBe(expected);
    }
    expect(seen).toHaveLength(6);
  });

  it('requireTenant fails loudly when no workspace is in scope', () => {
    expect(() => requireTenant()).toThrow(TenantContextError);
  });

  it('requireTenant refuses to treat the system as a workspace', () => {
    runAsSystem('test', () => {
      expect(() => requireTenant()).toThrow(TenantContextError);
    });
  });
});

describe('runAsSystem', () => {
  it('switches to a system context and records why', () => {
    runAsSystem('nightly cleanup', () => {
      expect(getContext()).toEqual({ kind: 'system', reason: 'nightly cleanup' });
    });
  });

  it('requires a reason', () => {
    expect(() => runAsSystem('', () => undefined)).toThrow(TenantContextError);
    expect(() => runAsSystem('   ', () => undefined)).toThrow(TenantContextError);
  });

  it('does not leak out of its block', () => {
    runAsSystem('test', () => undefined);

    expect(getContext()).toBeUndefined();
  });

  it('can be nested inside a tenant context and restores it afterwards', () => {
    runWithTenant(member('tenant-a'), () => {
      runAsSystem('inner job', () => {
        expect(getContext()?.kind).toBe('system');
      });
      expect(requireTenant().tenantId).toBe('tenant-a');
    });
  });
});
