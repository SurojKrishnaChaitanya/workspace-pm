import type { AuditService } from './audit/service.js';
import { createCommentService } from './comments/comment.service.js';
import type { CommentService } from './comments/comment.service.js';
import type { CommentStore } from './comments/store.js';
import { createLabelService } from './labels/label.service.js';
import type { LabelService } from './labels/label.service.js';
import type { LabelStore } from './labels/store.js';
import { createProjectService } from './projects/project.service.js';
import type { ProjectService } from './projects/project.service.js';
import type { ProjectStore } from './projects/store.js';
import type { TaskStore } from './tasks/store.js';
import { createTaskService } from './tasks/task.service.js';
import type { TaskService } from './tasks/task.service.js';
import type { WorkspaceStore } from './workspaces/store.js';

/**
 * The services behind everything under /api/w/:slug. They travel together, so adding a
 * feature means adding one property here, not editing every file the services are passed through.
 */
export interface TenantServices {
  projects: ProjectService;
  tasks: TaskService;
  labels: LabelService;
  comments: CommentService;
  /** Shared with the workspace and invitation services: one audit log, one writer. */
  audit: AuditService;
}

export interface TenantStores {
  projects: ProjectStore;
  tasks: TaskStore;
  labels: LabelStore;
  comments: CommentStore;
  audit: AuditService;
  /** Global (not workspace-owned): used to check that an assignee is a member. */
  workspaces: Pick<WorkspaceStore, 'findMembership'>;
}

/** Builds every workspace-level service from its stores: the one place that knows how they connect. */
export function createTenantServices(stores: TenantStores): TenantServices {
  return {
    projects: createProjectService({
      store: stores.projects,
      countTasksInColumn: (projectId, columnId) => stores.tasks.countInColumn(projectId, columnId),
      audit: stores.audit,
    }),
    tasks: createTaskService({
      tasks: stores.tasks,
      projects: stores.projects,
      members: stores.workspaces,
      labels: stores.labels,
      comments: stores.comments,
      audit: stores.audit,
    }),
    labels: createLabelService({ store: stores.labels, tasks: stores.tasks, audit: stores.audit }),
    comments: createCommentService({
      comments: stores.comments,
      tasks: stores.tasks,
      projects: stores.projects,
      audit: stores.audit,
    }),
    audit: stores.audit,
  };
}
