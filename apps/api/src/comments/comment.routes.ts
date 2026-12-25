import { createCommentSchema, listCommentsQuerySchema, updateCommentSchema } from '@app/shared';
import type {
  CommentResponse,
  CreateCommentInput,
  ListCommentsQuery,
  UpdateCommentInput,
} from '@app/shared';
import { Router } from 'express';
import { getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../tenancy/require-permission.js';
import { actorOf } from '../workspaces/actor.js';
import type { CommentService } from './comment.service.js';

/**
 * Mounted inside the workspace router at
 * /api/w/:slug/projects/:projectId/tasks/:taskId/comments.
 * Editing and deleting are not guarded here: they depend on who wrote the comment, so the
 * service decides.
 */
export function createCommentsRouter(comments: CommentService) {
  const router = Router({ mergeParams: true });
  const where = (params: Record<string, unknown>) => ({
    projectId: String(params.projectId),
    taskId: String(params.taskId),
  });

  router.get(
    '/',
    requirePermission('comment.view'),
    validate({ query: listCommentsQuerySchema }),
    async (req, res) => {
      const { projectId, taskId } = where(req.params);
      const { limit, offset } = req.query as unknown as ListCommentsQuery;
      res.json(
        await comments.list(actorOf(getAuth(req).userId, res), projectId, taskId, {
          limit,
          offset,
        }),
      );
    },
  );

  router.post(
    '/',
    requirePermission('comment.create'),
    validate({ body: createCommentSchema }),
    async (req, res) => {
      const { projectId, taskId } = where(req.params);
      const comment = await comments.create(
        actorOf(getAuth(req).userId, res),
        projectId,
        taskId,
        (req.body as CreateCommentInput).body,
      );
      res.status(201).json({ comment } satisfies CommentResponse);
    },
  );

  router.patch('/:commentId', validate({ body: updateCommentSchema }), async (req, res) => {
    const { projectId, taskId } = where(req.params);
    const comment = await comments.edit(
      actorOf(getAuth(req).userId, res),
      projectId,
      taskId,
      String(req.params.commentId),
      (req.body as UpdateCommentInput).body,
    );
    res.json({ comment } satisfies CommentResponse);
  });

  router.delete('/:commentId', async (req, res) => {
    const { projectId, taskId } = where(req.params);
    await comments.remove(
      actorOf(getAuth(req).userId, res),
      projectId,
      taskId,
      String(req.params.commentId),
    );
    res.status(204).end();
  });

  return router;
}
