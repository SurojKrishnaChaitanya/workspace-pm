import { MAX_LABELS_PER_WORKSPACE, can } from '@app/shared';
import type { Action, CreateLabelInput, Label, UpdateLabelInput } from '@app/shared';
import type { AuditService } from '../audit/service.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../lib/errors.js';
import type { TaskStore } from '../tasks/store.js';
import type { Actor } from '../workspaces/actor.js';
import { LabelNameTakenError } from './store.js';
import type { LabelRecord, LabelStore } from './store.js';

export interface LabelServiceDeps {
  store: LabelStore;
  /** To take a deleted label off the tasks that carry it. */
  tasks: Pick<TaskStore, 'removeLabelFromAll'>;
  /** Records who did what. Required, so a new service cannot forget it. */
  audit: Pick<AuditService, 'record'>;
}

export type LabelService = ReturnType<typeof createLabelService>;

const toLabel = (record: LabelRecord): Label => ({
  id: record.id,
  name: record.name,
  color: record.color,
  createdAt: record.createdAt.toISOString(),
});

const NAME_TAKEN = 'A label with that name already exists';

function assertCan(actor: Actor, action: Action): void {
  if (!can(actor.role, action)) throw new ForbiddenError();
}

export function createLabelService({ store, tasks, audit }: LabelServiceDeps) {
  return {
    async list(actor: Actor): Promise<Label[]> {
      assertCan(actor, 'label.view');
      const labels = await store.list();
      return labels.map(toLabel).sort((a, b) => a.name.localeCompare(b.name));
    },

    async create(actor: Actor, input: CreateLabelInput): Promise<Label> {
      assertCan(actor, 'label.create');
      if ((await store.count()) >= MAX_LABELS_PER_WORKSPACE) {
        throw new ConflictError(`A workspace can have at most ${MAX_LABELS_PER_WORKSPACE} labels`);
      }
      try {
        const created = await store.create({
          name: input.name,
          color: input.color,
          createdBy: actor.userId,
        });
        await audit.record(actor, {
          action: 'label.created',
          target: { type: 'label', id: created.id, label: created.name },
        });
        return toLabel(created);
      } catch (err) {
        if (err instanceof LabelNameTakenError) throw new ConflictError(NAME_TAKEN);
        throw err;
      }
    },

    async update(actor: Actor, id: string, input: UpdateLabelInput): Promise<Label> {
      assertCan(actor, 'label.update');
      try {
        const updated = await store.update(id, input);
        if (!updated) throw new NotFoundError('Label not found');
        return toLabel(updated);
      } catch (err) {
        if (err instanceof LabelNameTakenError) throw new ConflictError(NAME_TAKEN);
        throw err;
      }
    },

    /** Deleting a label also takes it off every task that had it. */
    async remove(actor: Actor, id: string): Promise<void> {
      assertCan(actor, 'label.delete');
      const label = await store.findById(id);
      // The label goes first, so nothing new can be given a label that is on its way out
      if (!(await store.delete(id))) throw new NotFoundError('Label not found');
      await tasks.removeLabelFromAll(id);
      await audit.record(actor, {
        action: 'label.deleted',
        target: { type: 'label', id, label: label?.name ?? null },
      });
    },
  };
}
