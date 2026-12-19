import mongoose, { Schema, Types, model } from 'mongoose';
import type { Model } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runWithTenant } from './context.js';
import { runAsSystem } from './system.js';
import { tenantPlugin } from './tenant-plugin.js';

/**
 * The same isolation rules, but against a real MongoDB, to prove the filters and stamped ids
 * really do what the DB-free tests say. Skipped unless TEST_MONGODB_URI is set.
 * Use a database whose name contains "test": the collection is emptied before every test.
 */
const uri = process.env.TEST_MONGODB_URI;

const itemSchema = new Schema({ title: String });
itemSchema.plugin(tenantPlugin);
// tenantId is added by the plugin at runtime, so describe it for TypeScript here
interface ItemFields {
  title?: string;
  tenantId?: unknown;
}
const Item: Model<ItemFields> = model<ItemFields>('PluginIntegrationItem', itemSchema);

const A = new Types.ObjectId().toString();
const B = new Types.ObjectId().toString();
const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
  runWithTenant({ tenantId, userId: 'user-1', role: 'member' }, async () => await fn());

describe.skipIf(!uri)('tenantPlugin against a real MongoDB', () => {
  beforeAll(async () => {
    await mongoose.connect(uri as string, { serverSelectionTimeoutMS: 10_000 });
    if (!mongoose.connection.name.toLowerCase().includes('test')) {
      await mongoose.disconnect();
      throw new Error('Refusing to run: the database name must contain "test".');
    }
    await Item.init();
  }, 60_000);
  afterAll(async () => {
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await runAsSystem('test cleanup', () => Item.collection.deleteMany({}));
  });

  it("never returns another workspace's documents", async () => {
    await asTenant(A, () => Item.create({ title: 'a-1' }));
    await asTenant(B, () => Item.create({ title: 'b-1' }));

    const seenByA = await asTenant(A, () => Item.find().lean());

    expect(seenByA.map((i) => i.title)).toEqual(['a-1']);
  });

  it('cannot find, update or delete another workspace’s document by its id', async () => {
    const created = await asTenant(B, () => Item.create({ title: 'b-1' }));

    expect(await asTenant(A, () => Item.findById(created._id))).toBeNull();
    const updated = await asTenant(A, () =>
      Item.updateOne({ _id: created._id }, { title: 'hacked' }),
    );
    expect(updated.matchedCount).toBe(0);
    const deleted = await asTenant(A, () => Item.deleteOne({ _id: created._id }));
    expect(deleted.deletedCount).toBe(0);

    expect((await asTenant(B, () => Item.findById(created._id).lean()))?.title).toBe('b-1');
  });

  it('stores the workspace id on new documents, whatever the client sent', async () => {
    const created = await asTenant(A, () => new Item({ title: 'x', tenantId: B }).save());

    expect(String(created.tenantId)).toBe(A);
  });

  it('counts and aggregates only the current workspace', async () => {
    await asTenant(A, () => Item.insertMany([{ title: '1' }, { title: '2' }]));
    await asTenant(B, () => Item.insertMany([{ title: '3' }]));

    expect(await asTenant(A, () => Item.countDocuments())).toBe(2);
    const grouped = await asTenant(A, () =>
      Item.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]),
    );
    expect(grouped).toEqual([{ _id: null, n: 2 }]);
  });
});
