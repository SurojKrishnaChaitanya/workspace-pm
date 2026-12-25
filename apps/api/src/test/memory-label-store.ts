import { randomUUID } from 'node:crypto';
import { requireTenant } from '../tenancy/context.js';
import { LabelNameTakenError } from '../labels/store.js';
import type { LabelRecord, LabelStore } from '../labels/store.js';

/**
 * A LabelStore that lives in memory. Like the real one it takes the workspace from the request
 * context and fails when there is none.
 */
export function createMemoryLabelStore(): LabelStore {
  const labels = new Map<string, LabelRecord>();
  const copy = (l: LabelRecord): LabelRecord => ({ ...l });
  const keyOf = (name: string) => name.trim().toLowerCase();

  const mine = (): LabelRecord[] => {
    const { tenantId } = requireTenant(); // throws with no workspace, whatever is asked
    return [...labels.values()].filter((l) => l.tenantId === tenantId);
  };
  const nameTaken = (name: string, exceptId?: string) =>
    mine().some((l) => l.id !== exceptId && keyOf(l.name) === keyOf(name));

  return {
    async create({ name, color, createdBy }) {
      const { tenantId } = requireTenant();
      if (nameTaken(name)) throw new LabelNameTakenError();
      const label: LabelRecord = {
        id: randomUUID(),
        tenantId,
        name,
        color,
        createdBy,
        createdAt: new Date(),
      };
      labels.set(label.id, label);
      return copy(label);
    },

    async list() {
      return mine()
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(copy);
    },

    async count() {
      return mine().length;
    },

    async findById(id) {
      const found = mine().find((l) => l.id === id);
      return found ? copy(found) : null;
    },

    async findByIds(ids) {
      const wanted = new Set(ids);
      return mine()
        .filter((l) => wanted.has(l.id))
        .map(copy);
    },

    async update(id, changes) {
      const found = mine().find((l) => l.id === id);
      if (!found) return null;
      if (changes.name !== undefined && nameTaken(changes.name, id))
        throw new LabelNameTakenError();
      if (changes.name !== undefined) found.name = changes.name;
      if (changes.color !== undefined) found.color = changes.color;
      return copy(found);
    },

    async delete(id) {
      const found = mine().find((l) => l.id === id);
      return found ? labels.delete(found.id) : false;
    },
  };
}
