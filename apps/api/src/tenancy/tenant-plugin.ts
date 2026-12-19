import { Schema, Types } from 'mongoose';
import type { Aggregate, HydratedDocument, MongooseQueryMiddleware, Query } from 'mongoose';
import { TenantContextError, getContext } from './context.js';

/**
 * Makes a Mongoose model tenant-owned. Add it to every model whose documents belong to a
 * workspace (projects, tasks, comments, labels):
 *
 *   schema.plugin(tenantPlugin);
 *
 * What it guarantees, with no effort from the code that uses the model:
 *  - every read, update and delete is restricted to the current workspace
 *  - every new document is stamped with the current workspace, ignoring anything the client sent
 *  - tenantId can never be changed afterwards
 *  - with NO workspace in scope, every operation fails instead of returning everyone's data
 *
 * Models that are not tenant-owned (User, Session, Tenant, Membership) must not use it.
 * Never use `Model.collection` (the raw driver): it skips all of this.
 */

const SCOPED_QUERY_OPS: MongooseQueryMiddleware[] = [
  'countDocuments',
  'deleteMany',
  'deleteOne',
  'distinct',
  'find',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'replaceOne',
  'updateMany',
  'updateOne',
];

const UPDATE_OPS = new Set(['findOneAndUpdate', 'updateMany', 'updateOne']);
const REPLACE_OPS = new Set(['findOneAndReplace', 'replaceOne']);

// Aggregation stages that can read other collections (and so other workspaces' data),
// write elsewhere, or must come first. Refused on tenant-owned models.
const FORBIDDEN_STAGES = new Set([
  '$lookup',
  '$graphLookup',
  '$unionWith',
  '$out',
  '$merge',
  '$geoNear',
  '$search',
  '$searchMeta',
  '$vectorSearch',
  '$collStats',
  '$indexStats',
  '$currentOp',
  '$listSessions',
  '$listLocalSessions',
  '$changeStream',
  '$documents',
]);

/**
 * Returns the workspace id to restrict this operation to, or null when running as the
 * system (unrestricted). Throws when there is no context at all: failing closed.
 */
function scopeFor(modelName: string, operation: string): string | null {
  const context = getContext();
  if (!context) {
    throw new TenantContextError(
      `${modelName}.${operation} ran with no workspace in scope. ` +
        'Wrap the work in runWithTenant (requests do this automatically).',
    );
  }
  return context.kind === 'system' ? null : context.tenantId;
}

function touchesTenantId(update: Record<string, unknown>): boolean {
  if ('tenantId' in update) return true;

  return Object.entries(update).some(([key, value]) => {
    if (!key.startsWith('$') || typeof value !== 'object' || value === null) return false;
    const fields = value as Record<string, unknown>;
    // $rename: { other: 'tenantId' } would also overwrite it
    return 'tenantId' in fields || Object.values(fields).includes('tenantId');
  });
}

function hasForbiddenStage(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasForbiddenStage);
  if (typeof node !== 'object' || node === null) return false;

  // Also looks inside $facet and similar nested pipelines
  return Object.entries(node).some(
    ([key, value]) => FORBIDDEN_STAGES.has(key) || hasForbiddenStage(value),
  );
}

function scopeQuery(query: Query<unknown, unknown>): void {
  // `op` ("find", "updateOne", ...) exists at runtime but is missing from Mongoose's typings
  const operation = (query as unknown as { op?: string }).op ?? 'query';
  const tenantId = scopeFor(query.model.modelName, operation);
  if (tenantId === null) return;

  // Our condition goes last, so it replaces any tenantId the caller put in their own filter
  query.setQuery({ ...query.getFilter(), tenantId });

  if (UPDATE_OPS.has(operation)) {
    const update = query.getUpdate();
    if (Array.isArray(update)) {
      throw new TenantContextError('Pipeline-style updates are not allowed on tenant-owned models');
    }
    if (update && touchesTenantId(update as Record<string, unknown>)) {
      throw new TenantContextError('tenantId cannot be changed');
    }
  }

  if (REPLACE_OPS.has(operation)) {
    // A replacement without tenantId would silently strip it from the document
    const replacement = query.getUpdate();
    if (replacement && typeof replacement === 'object' && !Array.isArray(replacement)) {
      query.setUpdate({ ...replacement, tenantId });
    }
  }
}

/** For a document that is already loaded: it must belong to the workspace in scope. */
function assertSameTenant(doc: HydratedDocument<{ tenantId?: Types.ObjectId }>): void {
  const tenantId = scopeFor(doc.constructor.name, 'document operation');
  if (tenantId !== null && doc.tenantId?.toString() !== tenantId) {
    throw new TenantContextError('Document belongs to a different workspace');
  }
}

export function tenantPlugin(schema: Schema): void {
  schema.add({
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      immutable: true,
      index: true,
    },
  });

  // find, count, update, delete and friends
  schema.pre(SCOPED_QUERY_OPS, function (this: Query<unknown, unknown>) {
    scopeQuery(this);
  });

  // estimatedDocumentCount reads collection metadata and cannot be filtered
  schema.pre('estimatedDocumentCount', function (this: Query<unknown, unknown>) {
    if (scopeFor(this.model.modelName, 'estimatedDocumentCount') !== null) {
      throw new TenantContextError(
        'estimatedDocumentCount cannot be limited to a workspace; use countDocuments',
      );
    }
  });

  // save() and create(): stamp new documents, and refuse to touch another workspace's
  // document. Runs before validation so the "required" check sees the stamped value.
  schema.pre('validate', function (this: HydratedDocument<{ tenantId?: Types.ObjectId }>) {
    const tenantId = scopeFor(this.constructor.name, 'save');
    if (tenantId === null) return;

    if (this.isNew) {
      this.tenantId = new Types.ObjectId(tenantId);
    } else {
      assertSameTenant(this);
    }
  });

  // doc.deleteOne() and doc.updateOne() on an already loaded document
  schema.pre(
    ['deleteOne', 'updateOne'],
    { document: true, query: false },
    function (this: HydratedDocument<{ tenantId?: Types.ObjectId }>) {
      assertSameTenant(this);
    },
  );

  // Model.insertMany(docs)
  schema.pre('insertMany', function (this: { modelName: string }, docs: unknown) {
    const tenantId = scopeFor(this.modelName, 'insertMany');
    if (tenantId === null) return;

    for (const doc of Array.isArray(docs) ? docs : [docs]) {
      if (typeof doc === 'object' && doc !== null) {
        (doc as { tenantId?: unknown }).tenantId = tenantId;
      }
    }
  });

  // bulkWrite takes raw operations that skip every hook above
  schema.pre('bulkWrite', function (this: { modelName: string }) {
    if (scopeFor(this.modelName, 'bulkWrite') !== null) {
      throw new TenantContextError('bulkWrite is not allowed on tenant-owned models');
    }
  });

  // Aggregations: put a tenant $match first, and refuse stages that reach other collections
  schema.pre('aggregate', function (this: Aggregate<unknown>) {
    const tenantId = scopeFor(this.model().modelName, 'aggregate');
    if (tenantId === null) return;

    const pipeline = this.pipeline();
    if (hasForbiddenStage(pipeline)) {
      throw new TenantContextError(
        'This aggregation stage is not allowed on tenant-owned models (it could read other workspaces)',
      );
    }
    pipeline.unshift({ $match: { tenantId: new Types.ObjectId(tenantId) } });
  });
}
