import { acceptInvitationSchema, createInvitationSchema } from '@app/shared';
import type {
  AcceptInvitationInput,
  CreateInvitationInput,
  InvitationListResponse,
  InvitationResponse,
  WorkspaceMembership,
} from '@app/shared';
import { Router } from 'express';
import type { RequestHandler } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import { createAuthenticate, getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../tenancy/require-permission.js';
import { actorOf } from './actor.js';
import type { RealtimeBus } from '../realtime/bus.js';
import type { InvitationService } from './invitation.service.js';

/**
 * Mounted inside the workspace router: /api/w/:slug/invitations.
 * By the time a request gets here the user is logged in and a member of the workspace.
 */
export function createWorkspaceInvitationsRouter(
  invitations: InvitationService,
  limitSending: RequestHandler = (_req, _res, next) => next(),
) {
  const router = Router({ mergeParams: true });

  // The service re-checks roles too (admins may not invite admins); this is the first gate
  router.use(requirePermission('member.invite'));

  router.get('/', async (req, res) => {
    const list = await invitations.list(actorOf(getAuth(req).userId, res));
    res.json({ invitations: list } satisfies InvitationListResponse);
  });

  router.post('/', limitSending, validate({ body: createInvitationSchema }), async (req, res) => {
    const invitation = await invitations.invite(
      actorOf(getAuth(req).userId, res),
      req.body as CreateInvitationInput,
    );
    res.status(201).json({ invitation } satisfies InvitationResponse);
  });

  router.delete('/:invitationId', async (req, res) => {
    const id = String(req.params.invitationId);
    await invitations.revoke(actorOf(getAuth(req).userId, res), id);
    res.status(204).end();
  });

  return router;
}

/** /api/invitations/accept: for the invited person, who is not a member of the workspace yet. */
export function createInvitationAcceptRouter(deps: {
  auth: Pick<AuthService, 'authenticate'>;
  invitations: InvitationService;
  realtime: { bus: Pick<RealtimeBus, 'publish'> };
}) {
  const router = Router();

  router.post(
    '/accept',
    createAuthenticate(deps.auth),
    validate({ body: acceptInvitationSchema }),
    async (req, res) => {
      const { token } = req.body as AcceptInvitationInput;
      const joined = await deps.invitations.accept(getAuth(req).userId, token);
      // This request is outside the workspace router, so it announces the new member itself
      deps.realtime.bus.publish(joined.workspace.id, { resource: 'members' });
      res.json(joined satisfies WorkspaceMembership);
    },
  );

  return router;
}
