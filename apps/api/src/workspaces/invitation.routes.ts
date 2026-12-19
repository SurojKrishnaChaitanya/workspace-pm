import { acceptInvitationSchema, createInvitationSchema } from '@app/shared';
import type {
  AcceptInvitationInput,
  CreateInvitationInput,
  InvitationListResponse,
  InvitationResponse,
  WorkspaceMembership,
} from '@app/shared';
import { Router } from 'express';
import type { Response } from 'express';
import type { AuthService } from '../auth/auth.service.js';
import { createAuthenticate, getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { getResolvedWorkspace } from '../tenancy/resolve-tenant.js';
import { requireRole } from '../tenancy/require-role.js';
import type { Actor, InvitationService } from './invitation.service.js';

/** Who is acting in the current workspace (the user from the login, the role from the membership). */
function actorOf(userId: string, res: Response): Actor {
  const { workspace, role } = getResolvedWorkspace(res);
  return { userId, role, workspace: { id: workspace.id, name: workspace.name } };
}

/**
 * Mounted inside the workspace router: /api/w/:slug/invitations.
 * By the time a request gets here the user is logged in and a member of the workspace.
 */
export function createWorkspaceInvitationsRouter(invitations: InvitationService) {
  const router = Router({ mergeParams: true });

  // The service re-checks roles too (admins may not invite admins); this is the first gate
  router.use(requireRole('owner', 'admin'));

  router.get('/', async (req, res) => {
    const list = await invitations.list(actorOf(getAuth(req).userId, res));
    res.json({ invitations: list } satisfies InvitationListResponse);
  });

  router.post('/', validate({ body: createInvitationSchema }), async (req, res) => {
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
}) {
  const router = Router();

  router.post(
    '/accept',
    createAuthenticate(deps.auth),
    validate({ body: acceptInvitationSchema }),
    async (req, res) => {
      const { token } = req.body as AcceptInvitationInput;
      const joined = await deps.invitations.accept(getAuth(req).userId, token);
      res.json(joined satisfies WorkspaceMembership);
    },
  );

  return router;
}
