import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import type { Model } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import { TenantContextError } from './context.js';
import { tenantPlugin } from './tenant-plugin.js';

/**
 * Every Mongoose model must make an explicit choice:
 *   - tenant-owned: uses tenantPlugin (so it is isolated automatically), or
 *   - global: listed below WITH a reason.
 * Forgetting the plugin on a new model, say Task, fails this test instead of leaking data.
 */

/** Models that are deliberately not tenant-owned, and why. Adding to this list needs a reviewer. */
const GLOBAL_MODELS: Record<string, string> = {
  User: 'a person exists across workspaces',
  Session: 'belongs to a user, not a workspace',
  AuthToken: 'email verification and password reset belong to a user',
  Identity: 'a login at an outside provider (Google) belongs to a user, not a workspace',
  Tenant: 'is the workspace itself',
  Membership: 'links a user to a workspace; queried to find which workspaces a user is in',
  Job: 'background queue shared by all workspaces; a worker has no workspace in scope, and the payload is only what is needed to do the job',
  Billing:
    'payment data written by the payment provider webhook, which has no user or workspace in scope; always looked up by an explicit workspaceId',
  BillingEvent: 'ids of payment webhooks already handled, so a repeated delivery is skipped',
  Invitation:
    'looked up by secret token before the person is in any workspace; always queried with an explicit tenantId',
};

const SRC = fileURLToPath(new URL('../', import.meta.url));

function modelFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return modelFiles(path);
    return /(^|-)models\.ts$/.test(entry.name) ? [path] : [];
  });
}

type Kind = 'tenant-owned' | 'global-with-tenantId-field' | 'plain';

/** Decides by behaviour: a tenant-owned model refuses to query with no workspace in scope. */
async function classify(model: Model<never>): Promise<Kind> {
  const path = model.schema.path('tenantId') as
    { options?: { immutable?: unknown; required?: unknown } } | undefined;
  if (!path) return 'plain';

  // No database here: with buffering off, a query that gets past our hooks fails immediately
  // instead of waiting for a connection that will never come
  (model.collection as unknown as { opts: { bufferCommands: boolean } }).opts.bufferCommands =
    false;
  const refusal = await model
    .find()
    .exec()
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  const refuses = refusal instanceof TenantContextError;
  return refuses && path.options?.immutable && path.options?.required
    ? 'tenant-owned'
    : 'global-with-tenantId-field';
}

describe('model registry', () => {
  let found: string[];

  beforeAll(async () => {
    // A model that never gets imported cannot be checked, so import every models file
    for (const file of modelFiles(SRC)) {
      await import(/* @vite-ignore */ file);
    }
    found = mongoose.modelNames();
  });

  it('finds the models files and the models in them', () => {
    expect(
      modelFiles(SRC)
        .map((f) => relative(SRC, f).split(sep).join('/'))
        .sort(),
    ).toEqual(
      expect.arrayContaining([
        'auth/models.ts',
        'workspaces/invitation-models.ts',
        'workspaces/models.ts',
      ]),
    );
    expect(found.length).toBeGreaterThanOrEqual(Object.keys(GLOBAL_MODELS).length);
  });

  it('has no model that skipped the choice (tenant-owned or listed as global)', async () => {
    const problems: string[] = [];

    for (const name of found) {
      const kind = await classify(mongoose.model(name) as Model<never>);
      const isGlobal = name in GLOBAL_MODELS;

      if (isGlobal && kind === 'tenant-owned')
        problems.push(`${name} is listed as global but uses tenantPlugin`);
      if (!isGlobal && kind !== 'tenant-owned') {
        problems.push(
          `${name} is not tenant-owned. Add schema.plugin(tenantPlugin), or list it in GLOBAL_MODELS with a reason.`,
        );
      }
    }

    expect(problems).toEqual([]);
  });

  it('has no stale entries in the global list', () => {
    expect(Object.keys(GLOBAL_MODELS).filter((name) => !found.includes(name))).toEqual([]);
  });
});

describe('model registry check itself', () => {
  // Separate connection so these throwaway models do not appear in the registry test above
  const scratch = mongoose.createConnection();
  const make = (name: string, withPlugin: boolean, withField = true) => {
    const schema = new mongoose.Schema({ title: String }, { bufferCommands: false });
    if (withPlugin) schema.plugin(tenantPlugin);
    else if (withField) schema.add({ tenantId: mongoose.Schema.Types.ObjectId });
    return scratch.model(name, schema) as unknown as Model<never>;
  };

  it('recognises a tenant-owned model', async () => {
    expect(await classify(make('CheckOwned', true))).toBe('tenant-owned');
  });

  it('catches a model that has a tenantId field but forgot the plugin', async () => {
    expect(await classify(make('CheckForgot', false))).toBe('global-with-tenantId-field');
  });

  it('catches a model with no tenantId at all', async () => {
    expect(await classify(make('CheckPlain', false, false))).toBe('plain');
  });
});
