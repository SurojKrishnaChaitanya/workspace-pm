import { MAX_COMMENTS_PER_TASK, can } from '@app/shared';
import type { Action, Comment, CommentListResponse } from '@app/shared';
import { ConflictError, ForbiddenError, NotFoundError } from '../lib/errors.js';
import type { AuditService } from '../audit/service.js';
import type { ProjectStore } from '../projects/store.js';
import type { TaskStore } from '../tasks/store.js';
import type { Actor } from '../workspaces/actor.js';
import type { CommentRecord, CommentStore } from './store.js';

export interface CommentServiceDeps {
  comments: CommentStore;
  tasks: Pick<TaskStore, 'findById'>;
  projects: Pick<ProjectStore, 'findById'>;
  /** Records who did what. Required, so a new service cannot forget it. */
  audit: Pick<AuditService, 'record'>;
  now?: () => Date;
}

export type CommentService = ReturnType<typeof createCommentService>;

const ARCHIVED = 'This project is archived. Restore it to make changes';

const toComment = (record: CommentRecord): Comment => ({
  id: record.id,
  taskId: record.taskId,
  authorId: record.authorId,
  body: record.body,
  createdAt: record.createdAt.toISOString(),
  editedAt: record.editedAt ? record.editedAt.toISOString() : null,
});

function assertCan(actor: Actor, action: Action): void {
  if (!can(actor.role, action)) throw new ForbiddenError();
}

export function createCommentService({
  comments,
  tasks,
  projects,
  audit,
  now = () => new Date(),
}: CommentServiceDeps) {
  /**
   * Comments hang off a task, and a task is reached through its project, so both must exist
   * (in this workspace) before any comment is touched. `forChange` also refuses an archived project.
   */
  async function checkTask(projectId: string, taskId: string, forChange: boolean): Promise<void> {
    const project = await projects.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');
    if (forChange && project.archivedAt) throw new ConflictError(ARCHIVED);
    if (!(await tasks.findById(projectId, taskId))) throw new NotFoundError('Task not found');
  }

  async function loadComment(taskId: string, commentId: string): Promise<CommentRecord> {
    const found = await comments.findById(taskId, commentId);
    if (!found) throw new NotFoundError('Comment not found');
    return found;
  }

  return {
    async list(
      actor: Actor,
      projectId: string,
      taskId: string,
      page: { limit: number; offset: number },
    ): Promise<CommentListResponse> {
      assertCan(actor, 'comment.view');
      await checkTask(projectId, taskId, false);
      const [rows, total] = await Promise.all([
        comments.list({ taskId, offset: page.offset, limit: page.limit }),
        comments.count(taskId),
      ]);
      return { comments: rows.map(toComment), total };
    },

    async create(actor: Actor, projectId: string, taskId: string, body: string): Promise<Comment> {
      assertCan(actor, 'comment.create');
      await checkTask(projectId, taskId, true);
      if ((await comments.count(taskId)) >= MAX_COMMENTS_PER_TASK) {
        throw new ConflictError(`A task can have at most ${MAX_COMMENTS_PER_TASK} comments`);
      }
      return toComment(await comments.create({ taskId, authorId: actor.userId, body }));
    },

    /** Only the author may change a comment, whatever their role. */
    async edit(
      actor: Actor,
      projectId: string,
      taskId: string,
      commentId: string,
      body: string,
    ): Promise<Comment> {
      // Roles that can never edit are refused before anything is looked up
      if (!can(actor.role, 'comment.edit', { own: true })) throw new ForbiddenError();
      await checkTask(projectId, taskId, true);
      const comment = await loadComment(taskId, commentId);
      if (!can(actor.role, 'comment.edit', { own: comment.authorId === actor.userId })) {
        throw new ForbiddenError();
      }
      const updated = await comments.updateBody(taskId, commentId, body, now());
      if (!updated) throw new NotFoundError('Comment not found'); // deleted meanwhile
      return toComment(updated);
    },

    /** Owners and admins may delete any comment; members only their own. */
    async remove(
      actor: Actor,
      projectId: string,
      taskId: string,
      commentId: string,
    ): Promise<void> {
      if (!can(actor.role, 'comment.delete', { own: true })) throw new ForbiddenError();
      await checkTask(projectId, taskId, true);
      const comment = await loadComment(taskId, commentId);
      if (!can(actor.role, 'comment.delete', { own: comment.authorId === actor.userId })) {
        throw new ForbiddenError();
      }
      await comments.delete(taskId, commentId); // already gone is fine: the goal is reached
      // Deleting your own comment is everyday editing. Removing someone else's is a moderation act.
      if (comment.authorId !== actor.userId) {
        await audit.record(actor, {
          action: 'comment.deleted_by_other',
          target: { type: 'comment', id: commentId, label: null },
          details: { authorId: comment.authorId, taskId },
        });
      }
    },
  };
}
