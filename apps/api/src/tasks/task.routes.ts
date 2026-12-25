import {
  createTaskSchema,
  listTasksQuerySchema,
  moveTaskSchema,
  updateTaskSchema,
} from '@app/shared';
import type {
  CreateTaskInput,
  ListTasksQuery,
  MoveTaskInput,
  TaskResponse,
  UpdateTaskInput,
} from '@app/shared';
import { Router } from 'express';
import { getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../tenancy/require-permission.js';
import { actorOf } from '../workspaces/actor.js';
import type { TaskService } from './task.service.js';

/**
 * Mounted inside the workspace router at /api/w/:slug/projects/:projectId/tasks.
 * Deleting is not guarded here: members may delete only their own tasks, which needs the task,
 * so the service decides.
 */
export function createTasksRouter(tasks: TaskService) {
  const router = Router({ mergeParams: true });
  const projectOf = (params: Record<string, unknown>) => String(params.projectId);

  router.get(
    '/',
    requirePermission('task.view'),
    validate({ query: listTasksQuerySchema }),
    async (req, res) => {
      const page = await tasks.list(
        actorOf(getAuth(req).userId, res),
        projectOf(req.params),
        req.query as unknown as ListTasksQuery,
      );
      res.json(page);
    },
  );

  router.post(
    '/',
    requirePermission('task.create'),
    validate({ body: createTaskSchema }),
    async (req, res) => {
      const task = await tasks.create(
        actorOf(getAuth(req).userId, res),
        projectOf(req.params),
        req.body as CreateTaskInput,
      );
      res.status(201).json({ task } satisfies TaskResponse);
    },
  );

  router.get('/:taskId', requirePermission('task.view'), async (req, res) => {
    const task = await tasks.get(
      actorOf(getAuth(req).userId, res),
      projectOf(req.params),
      String(req.params.taskId),
    );
    res.json({ task } satisfies TaskResponse);
  });

  router.patch(
    '/:taskId',
    requirePermission('task.update'),
    validate({ body: updateTaskSchema }),
    async (req, res) => {
      const task = await tasks.update(
        actorOf(getAuth(req).userId, res),
        projectOf(req.params),
        String(req.params.taskId),
        req.body as UpdateTaskInput,
      );
      res.json({ task } satisfies TaskResponse);
    },
  );

  router.post(
    '/:taskId/move',
    requirePermission('task.move'),
    validate({ body: moveTaskSchema }),
    async (req, res) => {
      const task = await tasks.move(
        actorOf(getAuth(req).userId, res),
        projectOf(req.params),
        String(req.params.taskId),
        req.body as MoveTaskInput,
      );
      res.json({ task } satisfies TaskResponse);
    },
  );

  router.delete('/:taskId', async (req, res) => {
    await tasks.remove(
      actorOf(getAuth(req).userId, res),
      projectOf(req.params),
      String(req.params.taskId),
    );
    res.status(204).end();
  });

  return router;
}
