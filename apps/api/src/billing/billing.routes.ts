import type { BillingInfo, BillingUrlResponse } from '@app/shared';
import { Router } from 'express';
import type { RequestHandler } from 'express';
import { getAuth } from '../auth/authenticate.js';
import { requirePermission } from '../tenancy/require-permission.js';
import { actorOf } from '../workspaces/actor.js';
import type { BillingService } from './service.js';

/** Mounted inside the workspace router: /api/w/:slug/billing. */
export function createBillingRouter(
  billing: BillingService,
  limitSessions: RequestHandler = (_req, _res, next) => next(),
) {
  const router = Router({ mergeParams: true });

  router.get('/', requirePermission('billing.view'), async (req, res) => {
    res.json((await billing.info(actorOf(getAuth(req).userId, res))) satisfies BillingInfo);
  });

  // Only the owner. Each call asks the provider for a page: limited per user
  router.post('/checkout', requirePermission('billing.manage'), limitSessions, async (req, res) => {
    const out = await billing.startCheckout(actorOf(getAuth(req).userId, res));
    res.json(out satisfies BillingUrlResponse);
  });

  router.post('/portal', requirePermission('billing.manage'), limitSessions, async (req, res) => {
    const out = await billing.openPortal(actorOf(getAuth(req).userId, res));
    res.json(out satisfies BillingUrlResponse);
  });

  // For providers with no hosted portal: cancel at the end of the paid period
  router.post('/cancel', requirePermission('billing.manage'), limitSessions, async (req, res) => {
    await billing.cancel(actorOf(getAuth(req).userId, res));
    res.status(204).end();
  });

  return router;
}
