import { can, planLimit, planLimitMessage } from '@app/shared';
import type { CreateInvitationInput, Invitation, Role, WorkspaceMembership } from '@app/shared';
import type { AuditService } from '../audit/service.js';
import type { AuthService } from '../auth/auth.service.js';
import type { Mailer } from '../auth/mailer.js';
import { generateOpaqueToken, hashToken } from '../auth/tokens.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PlanLimitError,
  UnauthenticatedError,
} from '../lib/errors.js';
import type { Actor } from './actor.js';
import { invitationEmail } from './invitation-emails.js';
import { AlreadyMemberError, InvitationUnavailableError } from './invitation-store.js';
import type { InvitationRecord, InvitationStore } from './invitation-store.js';
import type { WorkspaceStore } from './store.js';

export const INVITATION_TTL_DAYS = 7;

export interface InvitationServiceDeps {
  invitations: InvitationStore;
  workspaces: WorkspaceStore;
  auth: Pick<AuthService, 'getUser'>;
  mailer: Mailer;
  /** Records who did what. Required, so a new service cannot forget it. */
  audit: Pick<AuditService, 'record'>;
  env: { CLIENT_URL: string };
  now?: () => Date;
}

export type InvitationService = ReturnType<typeof createInvitationService>;

export type { Actor };

const toInvitation = (record: InvitationRecord): Invitation => ({
  id: record.id,
  email: record.email,
  role: record.role,
  createdAt: record.createdAt.toISOString(),
  expiresAt: record.expiresAt.toISOString(),
});

/**
 * Who may hand out which role:
 *  - owners and admins can invite and revoke;
 *  - only owners can invite (or revoke an invitation for) an admin, so admins cannot
 *    promote people to their own level.
 */
function assertMayManage(actor: Actor, invitedRole: Role): void {
  if (!can(actor.role, 'member.invite')) throw new ForbiddenError();
  if (invitedRole === 'admin' && !can(actor.role, 'member.inviteAdmin')) {
    throw new ForbiddenError('Only the workspace owner can invite or remove admins');
  }
}

const UNAVAILABLE = 'This invitation is invalid or has expired';

export function createInvitationService({
  invitations,
  workspaces,
  auth,
  mailer,
  audit,
  env,
  now = () => new Date(),
}: InvitationServiceDeps) {
  return {
    async invite(actor: Actor, input: CreateInvitationInput): Promise<Invitation> {
      assertMayManage(actor, input.role);

      const inviter = await auth.getUser(actor.userId);
      if (!inviter) throw new UnauthenticatedError();

      // Members plus open invitations (other than one this replaces) must fit the plan
      const plan = actor.workspace.plan ?? 'free';
      const [members, pending] = await Promise.all([
        workspaces.listMembers(actor.workspace.id),
        invitations.listPending(actor.workspace.id, now()),
      ]);
      const reserved = members.length + pending.filter((p) => p.email !== input.email).length;
      if (reserved >= planLimit(plan, 'members')) {
        throw new PlanLimitError(planLimitMessage(plan, 'members'));
      }

      // Inviting the same address again replaces the earlier invitation: only the newest link works
      await invitations.revokePendingForEmail(actor.workspace.id, input.email, now());

      const { token, hash } = generateOpaqueToken();
      const record = await invitations.create({
        tenantId: actor.workspace.id,
        email: input.email,
        role: input.role,
        tokenHash: hash,
        invitedBy: actor.userId,
        expiresAt: new Date(now().getTime() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000),
      });

      const url = new URL('/accept-invitation', env.CLIENT_URL);
      url.searchParams.set('token', token);

      try {
        await mailer.send({
          to: input.email,
          ...invitationEmail({
            inviterName: inviter.name,
            workspaceName: actor.workspace.name,
            role: input.role,
            link: url.toString(),
            expiresInDays: INVITATION_TTL_DAYS,
          }),
        });
      } catch (err) {
        // An invitation nobody received should not sit in the pending list
        await invitations.revoke(actor.workspace.id, record.id, now());
        throw err;
      }

      await audit.record(actor, {
        action: 'invitation.created',
        target: { type: 'invitation', id: record.id, label: record.email },
        details: { role: record.role },
      });
      return toInvitation(record);
    },

    async list(actor: Actor): Promise<Invitation[]> {
      assertMayManage(actor, 'member');
      const pending = await invitations.listPending(actor.workspace.id, now());
      return pending.map(toInvitation);
    },

    async revoke(actor: Actor, invitationId: string): Promise<void> {
      assertMayManage(actor, 'member');

      // Scoped to the actor's workspace: an id from another workspace is simply not found
      const found = await invitations.findById(actor.workspace.id, invitationId);
      if (!found) throw new NotFoundError('Invitation not found');
      assertMayManage(actor, found.role);

      const revoked = await invitations.revoke(actor.workspace.id, found.id, now());
      if (!revoked) throw new NotFoundError('Invitation not found'); // already used, revoked or expired
      await audit.record(actor, {
        action: 'invitation.revoked',
        target: { type: 'invitation', id: found.id, label: found.email },
        details: { role: found.role },
      });
    },

    /** The invited person accepts with the secret token from their email. */
    async accept(userId: string, token: string): Promise<WorkspaceMembership> {
      const invitation = await invitations.findByTokenHash(hashToken(token));
      const usable =
        invitation &&
        invitation.acceptedAt === null &&
        invitation.revokedAt === null &&
        invitation.expiresAt.getTime() > now().getTime();
      // Unknown, used, revoked and expired all look the same from outside
      if (!usable) throw new BadRequestError(UNAVAILABLE);

      const user = await auth.getUser(userId);
      if (!user) throw new UnauthenticatedError();
      // The invitation names an email address; being logged in is not enough
      if (!user.emailVerified) throw new ForbiddenError('Verify your email address to continue');
      if (user.email !== invitation.email) {
        throw new ForbiddenError('This invitation was sent to a different email address');
      }

      // The plan may have changed since the invitation was sent (a downgrade): re-check at the door
      const target = await workspaces.findById(invitation.tenantId);
      if (target) {
        const members = await workspaces.listMembers(target.id);
        if (members.length >= planLimit(target.plan, 'members')) {
          throw new PlanLimitError(
            'This workspace has reached the member limit of its plan. Ask the owner to upgrade, then try again',
          );
        }
      }

      try {
        const membership = await invitations.accept(invitation.id, userId, now());
        const mine = await workspaces.listForUser(userId);
        const entry = mine.find((m) => m.workspace.id === membership.tenantId);
        if (!entry) throw new Error('Workspace missing right after joining');
        const { id, name, slug, plan } = entry.workspace;
        // The new member is the actor: they are the one who did this
        await audit.record(
          { userId, role: membership.role, workspace: { id, name, plan } },
          {
            action: 'member.joined',
            target: { type: 'member', id: userId, label: user.name },
            details: { role: membership.role },
          },
        );
        return { workspace: { id, name, slug, plan }, role: membership.role };
      } catch (err) {
        if (err instanceof InvitationUnavailableError) throw new BadRequestError(UNAVAILABLE);
        if (err instanceof AlreadyMemberError) {
          throw new ConflictError('You are already a member of this workspace');
        }
        throw err;
      }
    },
  };
}
