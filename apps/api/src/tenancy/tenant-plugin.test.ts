import { Schema, Types, model } from 'mongoose';
import type { Model, PipelineStage } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { TenantContextError, runWithTenant } from './context.js';
import { runAsSystem } from './system.js';
import { tenantPlugin } from './tenant-plugin.js';

/**
 * These tests need no database. Mongoose runs every hook BEFORE it talks to MongoDB, so with
 * buffering switched off each operation runs all of our code and then fails at the driver with a
 * "bufferCommands" error. We check the exact filter, update or document at that point: what
 * would have been sent to MongoDB. (A real-database version is in tenant-plugin.integration.test.ts.)
 */
const noteSchema = new Schema({ title: String, done: Boolean }, { bufferCommands: false });
noteSchema.plugin(tenantPlugin);
// tenantId is added by the plugin at runtime, so describe it for TypeScript here
interface NoteFields {
  title?: string;
  done?: boolean;
  tenantId?: unknown;
}
const Note: Model<NoteFields> = model<NoteFields>('PluginTestNote', noteSchema);

const A = '64b7f0c2a1b2c3d4e5f60001';
const B = '64b7f0c2a1b2c3d4e5f60002';
const NOTE_ID = '64b7f0c2a1b2c3d4e5f60abc';

const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
  runWithTenant({ tenantId, userId: 'user-1', role: 'member' }, fn);

async function errorOf(work: PromiseLike<unknown>): Promise<unknown> {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error;
  }
}

/** The operation got through all our hooks and was only stopped by the missing database. */
function expectReachedDriver(error: unknown) {
  expect(error).not.toBeInstanceOf(TenantContextError);
  expect(String(error)).toMatch(/bufferCommands/);
}

const tenantOf = (value: unknown) => String(value);

describe('tenantPlugin: schema', () => {
  it('adds a required, immutable, indexed tenantId', () => {
    const path = Note.schema.path('tenantId');

    expect(path.options).toMatchObject({ required: true, immutable: true, index: true });
  });
});

describe('tenantPlugin: with no workspace in scope, everything fails closed', () => {
  const cases: [string, () => PromiseLike<unknown>][] = [
    ['find', () => Note.find({}).exec()],
    ['findOne', () => Note.findOne({}).exec()],
    ['findById', () => Note.findById(NOTE_ID).exec()],
    ['countDocuments', () => Note.countDocuments({}).exec()],
    ['estimatedDocumentCount', () => Note.estimatedDocumentCount().exec()],
    ['distinct', () => Note.distinct('title').exec()],
    ['updateOne', () => Note.updateOne({}, { title: 'x' }).exec()],
    ['updateMany', () => Note.updateMany({}, { title: 'x' }).exec()],
    ['deleteOne', () => Note.deleteOne({}).exec()],
    ['deleteMany', () => Note.deleteMany({}).exec()],
    ['findOneAndUpdate', () => Note.findOneAndUpdate({}, { title: 'x' }).exec()],
    ['replaceOne', () => Note.replaceOne({}, { title: 'x' }).exec()],
    ['save', () => new Note({ title: 'x' }).save()],
    ['create', () => Note.create({ title: 'x' })],
    ['insertMany', () => Note.insertMany([{ title: 'x' }])],
    ['aggregate', () => Note.aggregate([{ $match: {} }]).exec()],
    ['bulkWrite', () => Note.bulkWrite([{ insertOne: { document: { title: 'x' } } }])],
  ];

  it.each(cases)('%s', async (_name, run) => {
    expect(await errorOf(run())).toBeInstanceOf(TenantContextError);
  });
});

describe('tenantPlugin: reads are limited to the current workspace', () => {
  it('find', async () => {
    const query = Note.find({ title: 'x' });
    expectReachedDriver(await asTenant(A, () => errorOf(query.exec())));

    expect(query.getFilter()).toMatchObject({ title: 'x' });
    expect(tenantOf(query.getFilter().tenantId)).toBe(A);
  });

  it('findOne and findById', async () => {
    const one = Note.findOne({ title: 'x' });
    const byId = Note.findById(NOTE_ID);
    expectReachedDriver(await asTenant(A, () => errorOf(one.exec())));
    expectReachedDriver(await asTenant(A, () => errorOf(byId.exec())));

    expect(tenantOf(one.getFilter().tenantId)).toBe(A);
    expect(tenantOf(byId.getFilter().tenantId)).toBe(A);
    expect(String(byId.getFilter()._id)).toBe(NOTE_ID);
  });

  it('countDocuments and distinct', async () => {
    const count = Note.countDocuments({ done: true });
    const distinct = Note.distinct('title', { done: true });
    expectReachedDriver(await asTenant(A, () => errorOf(count.exec())));
    expectReachedDriver(await asTenant(A, () => errorOf(distinct.exec())));

    expect(tenantOf(count.getFilter().tenantId)).toBe(A);
    expect(tenantOf(distinct.getFilter().tenantId)).toBe(A);
  });

  it('replaces a tenantId the caller put in their own filter', async () => {
    const query = Note.find({ tenantId: B });
    expectReachedDriver(await asTenant(A, () => errorOf(query.exec())));

    expect(tenantOf(query.getFilter().tenantId)).toBe(A);
  });

  it('keeps $or filters, with the workspace condition added on top', async () => {
    const query = Note.find({ $or: [{ title: 'a' }, { tenantId: B }] });
    expectReachedDriver(await asTenant(A, () => errorOf(query.exec())));

    const filter = query.getFilter();
    expect(tenantOf(filter.tenantId)).toBe(A);
    expect(filter.$or).toHaveLength(2);
  });

  it('refuses estimatedDocumentCount, which cannot be limited to a workspace', async () => {
    const error = await asTenant(A, () => errorOf(Note.estimatedDocumentCount().exec()));

    expect(error).toBeInstanceOf(TenantContextError);
  });
});

describe('tenantPlugin: updates and deletes are limited to the current workspace', () => {
  const updates = {
    updateOne: () => Note.updateOne({ title: 'x' }, { $set: { done: true } }),
    updateMany: () => Note.updateMany({ title: 'x' }, { $set: { done: true } }),
    findOneAndUpdate: () => Note.findOneAndUpdate({ title: 'x' }, { $set: { done: true } }),
  };
  it.each(Object.keys(updates) as (keyof typeof updates)[])('%s', async (operation) => {
    const query = updates[operation]();
    expectReachedDriver(await asTenant(A, () => errorOf(query.exec())));

    expect(tenantOf(query.getFilter().tenantId)).toBe(A);
  });

  const deletes = {
    deleteOne: () => Note.deleteOne({ title: 'x' }),
    deleteMany: () => Note.deleteMany({ title: 'x' }),
    findOneAndDelete: () => Note.findOneAndDelete({ title: 'x' }),
  };
  it.each(Object.keys(deletes) as (keyof typeof deletes)[])('%s', async (operation) => {
    const query = deletes[operation]();
    expectReachedDriver(await asTenant(A, () => errorOf(query.exec())));

    expect(tenantOf(query.getFilter().tenantId)).toBe(A);
  });

  it('refuses to change tenantId, however it is written', async () => {
    const attempts = [
      Note.updateOne({}, { $set: { tenantId: B } }),
      Note.updateOne({}, { tenantId: B }),
      Note.updateMany({}, { $setOnInsert: { tenantId: B } }),
      Note.updateOne({}, { $unset: { tenantId: '' } }),
      Note.updateOne({}, { $rename: { title: 'tenantId' } }),
      Note.findOneAndUpdate({}, { $set: { tenantId: B } }),
    ];

    for (const query of attempts) {
      expect(await asTenant(A, () => errorOf(query.exec()))).toBeInstanceOf(TenantContextError);
    }
  });

  it('refuses pipeline-style updates even when Mongoose is told to allow them', async () => {
    // Mongoose refuses these by default; this proves we also refuse them if someone opts in
    const query = Note.updateOne({}, [{ $set: { tenantId: B } }], { updatePipeline: true });

    expect(await asTenant(A, () => errorOf(query.exec()))).toBeInstanceOf(TenantContextError);
  });

  const replaces = {
    replaceOne: () => Note.replaceOne({ title: 'old' }, { title: 'new', tenantId: B }),
    findOneAndReplace: () =>
      Note.findOneAndReplace({ title: 'old' }, { title: 'new', tenantId: B }),
  };
  it.each(Object.keys(replaces) as (keyof typeof replaces)[])(
    '%s keeps the replacement inside the workspace',
    async (operation) => {
      const query = replaces[operation]();
      expectReachedDriver(await asTenant(A, () => errorOf(query.exec())));

      expect(tenantOf(query.getFilter().tenantId)).toBe(A);
      expect(tenantOf((query.getUpdate() as { tenantId: unknown }).tenantId)).toBe(A);
    },
  );

  it('stamps a replacement that forgot tenantId, so the document is not orphaned', async () => {
    const query = Note.replaceOne({ title: 'old' }, { title: 'new' });
    await asTenant(A, () => errorOf(query.exec()));

    expect(tenantOf((query.getUpdate() as { tenantId: unknown }).tenantId)).toBe(A);
  });
});

describe('tenantPlugin: new documents belong to the current workspace', () => {
  it('stamps save() and ignores a tenantId sent by the client', async () => {
    const note = new Note({ title: 'x', tenantId: B });
    const error = await asTenant(A, () => errorOf(note.save()));

    expectReachedDriver(error);
    expect(tenantOf(note.tenantId)).toBe(A);
  });

  it('stamps create()', async () => {
    const error = await asTenant(A, () => errorOf(Note.create({ title: 'x', tenantId: B })));

    expectReachedDriver(error);
  });

  it('stamps every document in insertMany(), including spoofed ones', async () => {
    const docs = [{ title: 'a', tenantId: B }, { title: 'b' }];
    const error = await asTenant(A, () => errorOf(Note.insertMany(docs)));

    expectReachedDriver(error);
    expect(docs.map((d) => tenantOf(d.tenantId))).toEqual([A, A]);
  });

  it('refuses to save a loaded document that belongs to another workspace', async () => {
    const foreign = Note.hydrate({ _id: new Types.ObjectId(NOTE_ID), title: 'x', tenantId: B });
    foreign.title = 'changed';

    expect(await asTenant(A, () => errorOf(foreign.save()))).toBeInstanceOf(TenantContextError);
  });

  it('allows saving a loaded document that belongs to the current workspace', async () => {
    const own = Note.hydrate({ _id: new Types.ObjectId(NOTE_ID), title: 'x', tenantId: A });
    own.title = 'changed';

    expectReachedDriver(await asTenant(A, () => errorOf(own.save())));
  });

  it('refuses doc.deleteOne() on another workspace\u2019s document', async () => {
    const foreign = Note.hydrate({ _id: new Types.ObjectId(NOTE_ID), title: 'x', tenantId: B });

    expect(await asTenant(A, () => errorOf(foreign.deleteOne()))).toBeInstanceOf(
      TenantContextError,
    );
  });
});

describe('tenantPlugin: aggregations', () => {
  it('puts a workspace $match first', async () => {
    const aggregate = Note.aggregate([{ $group: { _id: '$title', total: { $sum: 1 } } }]);
    expectReachedDriver(await asTenant(A, () => errorOf(aggregate.exec())));

    const [first, second] = aggregate.pipeline();
    expect(tenantOf((first as { $match: { tenantId: unknown } }).$match.tenantId)).toBe(A);
    expect(second).toHaveProperty('$group');
  });

  it.each([
    ['$lookup', { $lookup: { from: 'others', localField: 'a', foreignField: 'b', as: 'x' } }],
    [
      '$graphLookup',
      {
        $graphLookup: {
          from: 'others',
          startWith: '$a',
          connectFromField: 'a',
          connectToField: 'b',
          as: 'x',
        },
      },
    ],
    ['$unionWith', { $unionWith: 'others' }],
    ['$out', { $out: 'others' }],
    ['$merge', { $merge: { into: 'others' } }],
    ['$geoNear', { $geoNear: { near: [0, 0], distanceField: 'd' } }],
    [
      'a $lookup hidden inside $facet',
      {
        $facet: {
          sneaky: [{ $lookup: { from: 'others', localField: 'a', foreignField: 'b', as: 'x' } }],
        },
      },
    ],
  ])('refuses %s', async (_name, stage) => {
    const aggregate = Note.aggregate([stage as PipelineStage]);

    expect(await asTenant(A, () => errorOf(aggregate.exec()))).toBeInstanceOf(TenantContextError);
  });
});

describe('tenantPlugin: bulkWrite', () => {
  it('is refused inside a workspace', async () => {
    const error = await asTenant(A, () =>
      errorOf(Note.bulkWrite([{ insertOne: { document: { title: 'x' } } }])),
    );

    expect(error).toBeInstanceOf(TenantContextError);
  });
});

describe('tenantPlugin: system context', () => {
  it('leaves queries unrestricted', async () => {
    const query = Note.find({ title: 'x' });
    const error = await runAsSystem('test', () => errorOf(query.exec()));

    expectReachedDriver(error);
    expect(query.getFilter()).toEqual({ title: 'x' });
  });

  it('allows estimatedDocumentCount and bulkWrite', async () => {
    const count = await runAsSystem('test', () => errorOf(Note.estimatedDocumentCount().exec()));
    const bulk = await runAsSystem('test', () =>
      errorOf(Note.bulkWrite([{ insertOne: { document: { title: 'x', tenantId: A } } }])),
    );

    expectReachedDriver(count);
    expectReachedDriver(bulk);
  });

  it('does not guess a workspace for new documents: tenantId must be given', async () => {
    const without = await runAsSystem('test', () => errorOf(new Note({ title: 'x' }).save()));
    const withId = await runAsSystem('test', () =>
      errorOf(new Note({ title: 'x', tenantId: A }).save()),
    );

    expect((without as Error).name).toBe('ValidationError');
    expectReachedDriver(withId);
  });
});
