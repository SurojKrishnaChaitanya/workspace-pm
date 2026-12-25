import {
  createColumnSchema,
  createProjectSchema,
  listProjectsQuerySchema,
  reorderColumnsSchema,
  updateColumnSchema,
  updateProjectSchema,
} from '@app/shared';
import type {
  CreateColumnInput,
  CreateProjectInput,
  ProjectListResponse,
  ProjectResponse,
  ReorderColumnsInput,
  UpdateColumnInput,
  UpdateProjectInput,
} from '@app/shared';
import { Router } from 'express';
import { getAuth } from '../auth/authenticate.js';
import { validate } from '../middleware/validate.js';
import { requirePermission } from '../tenancy/require-permission.js';
import { actorOf } from '../workspaces/actor.js';
import type { ProjectService } from './project.service.js';

/**
 * Mounted inside the workspace router: /api/w/:slug/projects.
 * By the time a request gets here the user is logged in and a member of the workspace; the
 * permission middleware is the first gate and the service checks again.
 */
export function createProjectsRouter(projects: ProjectService) {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    requirePermission('project.view'),
    validate({ query: listProjectsQuerySchema }),
    async (req, res) => {
      const { archived } = req.query as unknown as { archived: boolean };
      const list = await projects.list(actorOf(getAuth(req).userId, res), { archived });
      res.json({ projects: list } satisfies ProjectListResponse);
    },
  );

  router.post(
    '/',
    requirePermission('project.create'),
    validate({ body: createProjectSchema }),
    async (req, res) => {
      const project = await projects.create(
        actorOf(getAuth(req).userId, res),
        req.body as CreateProjectInput,
      );
      res.status(201).json({ project } satisfies ProjectResponse);
    },
  );

  router.get('/:projectId', requirePermission('project.view'), async (req, res) => {
    const project = await projects.get(
      actorOf(getAuth(req).userId, res),
      String(req.params.projectId),
    );
    res.json({ project } satisfies ProjectResponse);
  });

  router.patch(
    '/:projectId',
    requirePermission('project.update'),
    validate({ body: updateProjectSchema }),
    async (req, res) => {
      const project = await projects.update(
        actorOf(getAuth(req).userId, res),
        String(req.params.projectId),
        req.body as UpdateProjectInput,
      );
      res.json({ project } satisfies ProjectResponse);
    },
  );

  router.post('/:projectId/archive', requirePermission('project.archive'), async (req, res) => {
    const project = await projects.archive(
      actorOf(getAuth(req).userId, res),
      String(req.params.projectId),
    );
    res.json({ project } satisfies ProjectResponse);
  });

  router.post('/:projectId/restore', requirePermission('project.archive'), async (req, res) => {
    const project = await projects.restore(
      actorOf(getAuth(req).userId, res),
      String(req.params.projectId),
    );
    res.json({ project } satisfies ProjectResponse);
  });

  router.post(
    '/:projectId/columns',
    requirePermission('column.manage'),
    validate({ body: createColumnSchema }),
    async (req, res) => {
      const project = await projects.addColumn(
        actorOf(getAuth(req).userId, res),
        String(req.params.projectId),
        req.body as CreateColumnInput,
      );
      res.status(201).json({ project } satisfies ProjectResponse);
    },
  );

  // Registered before /columns/:columnId so "order" is never taken for a column id
  router.put(
    '/:projectId/columns/order',
    requirePermission('column.manage'),
    validate({ body: reorderColumnsSchema }),
    async (req, res) => {
      const { columnIds } = req.body as ReorderColumnsInput;
      const project = await projects.reorderColumns(
        actorOf(getAuth(req).userId, res),
        String(req.params.projectId),
        columnIds,
      );
      res.json({ project } satisfies ProjectResponse);
    },
  );

  router.patch(
    '/:projectId/columns/:columnId',
    requirePermission('column.manage'),
    validate({ body: updateColumnSchema }),
    async (req, res) => {
      const project = await projects.renameColumn(
        actorOf(getAuth(req).userId, res),
        String(req.params.projectId),
        String(req.params.columnId),
        req.body as UpdateColumnInput,
      );
      res.json({ project } satisfies ProjectResponse);
    },
  );

  router.delete(
    '/:projectId/columns/:columnId',
    requirePermission('column.manage'),
    async (req, res) => {
      const project = await projects.removeColumn(
        actorOf(getAuth(req).userId, res),
        String(req.params.projectId),
        String(req.params.columnId),
      );
      res.json({ project } satisfies ProjectResponse);
    },
  );

  return router;
}
