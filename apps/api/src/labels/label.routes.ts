import { createLabelSchema, updateLabelSchema } from '@app/shared';
import type {
  CreateLabelInput,
  LabelListResponse,
  LabelResponse,
  UpdateLabelInput,
} from '@app/shared';
import { Router } from 'express';
import { getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../tenancy/require-permission.js';
import { actorOf } from '../workspaces/actor.js';
import type { LabelService } from './label.service.js';

/** Mounted inside the workspace router: /api/w/:slug/labels. */
export function createLabelsRouter(labels: LabelService) {
  const router = Router({ mergeParams: true });

  router.get('/', requirePermission('label.view'), async (req, res) => {
    const list = await labels.list(actorOf(getAuth(req).userId, res));
    res.json({ labels: list } satisfies LabelListResponse);
  });

  router.post(
    '/',
    requirePermission('label.create'),
    validate({ body: createLabelSchema }),
    async (req, res) => {
      const label = await labels.create(
        actorOf(getAuth(req).userId, res),
        req.body as CreateLabelInput,
      );
      res.status(201).json({ label } satisfies LabelResponse);
    },
  );

  router.patch(
    '/:labelId',
    requirePermission('label.update'),
    validate({ body: updateLabelSchema }),
    async (req, res) => {
      const label = await labels.update(
        actorOf(getAuth(req).userId, res),
        String(req.params.labelId),
        req.body as UpdateLabelInput,
      );
      res.json({ label } satisfies LabelResponse);
    },
  );

  router.delete('/:labelId', requirePermission('label.delete'), async (req, res) => {
    await labels.remove(actorOf(getAuth(req).userId, res), String(req.params.labelId));
    res.status(204).end();
  });

  return router;
}
