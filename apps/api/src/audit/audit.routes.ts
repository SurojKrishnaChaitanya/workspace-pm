import { listAuditQuerySchema } from '@app/shared';
import type { ListAuditQuery } from '@app/shared';
import { Router } from 'express';
import { getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../tenancy/require-permission.js';
import { actorOf } from '../workspaces/actor.js';
import type { AuditService } from './service.js';

/** Mounted inside the workspace router at /api/w/:slug/audit. Read-only: there is no way to write here. */
export function createAuditRouter(audit: AuditService) {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    requirePermission('audit.view'),
    validate({ query: listAuditQuerySchema }),
    async (req, res) => {
      const query = req.query as unknown as ListAuditQuery;
      res.json(await audit.list(actorOf(getAuth(req).userId, res), query));
    },
  );

  return router;
}
