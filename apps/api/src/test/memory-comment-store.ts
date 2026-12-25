import { randomUUID } from 'node:crypto';
import { requireTenant } from '../tenancy/context.js';
import type { CommentRecord, CommentStore } from '../comments/store.js';

/**
 * A CommentStore that lives in memory. Like the real one it takes the workspace from the
 * request context and fails when there is none, and every method is limited to one task.
 */
export function createMemoryCommentStore(): CommentStore {
  const comments = new Map<string, CommentRecord>();
  const copy = (c: CommentRecord): CommentRecord => ({ ...c });

  /** Insertion order is creation order, which keeps comments made in the same millisecond in order. */
  const ofTask = (taskId: string): CommentRecord[] => {
    const { tenantId } = requireTenant(); // throws with no workspace, whatever is asked
    return [...comments.values()].filter((c) => c.tenantId === tenantId && c.taskId === taskId);
  };

  return {
    async create({ taskId, authorId, body }) {
      const { tenantId } = requireTenant();
      const comment: CommentRecord = {
        id: randomUUID(),
        tenantId,
        taskId,
        authorId,
        body,
        createdAt: new Date(),
        editedAt: null,
      };
      comments.set(comment.id, comment);
      return copy(comment);
    },

    async list({ taskId, offset, limit }) {
      return ofTask(taskId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(offset, offset + limit)
        .map(copy);
    },

    async count(taskId) {
      return ofTask(taskId).length;
    },

    async findById(taskId, commentId) {
      const found = ofTask(taskId).find((c) => c.id === commentId);
      return found ? copy(found) : null;
    },

    async updateBody(taskId, commentId, body, editedAt) {
      const found = ofTask(taskId).find((c) => c.id === commentId);
      if (!found) return null;
      found.body = body;
      found.editedAt = editedAt;
      return copy(found);
    },

    async delete(taskId, commentId) {
      const found = ofTask(taskId).find((c) => c.id === commentId);
      return found ? comments.delete(found.id) : false;
    },

    async deleteByTask(taskId) {
      for (const comment of ofTask(taskId)) comments.delete(comment.id);
    },
  };
}
