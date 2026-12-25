export interface CommentRecord {
  id: string;
  tenantId: string;
  taskId: string;
  authorId: string;
  body: string;
  createdAt: Date;
  /** Null until the author changes the text. */
  editedAt: Date | null;
}

/**
 * Where comments are kept. Comments belong to a task (and so to a workspace). Like the other
 * tenant-owned stores, no method takes a workspace id: it comes from the request context.
 * The service makes sure the task belongs to the project in the URL before asking for its
 * comments.
 */
export interface CommentStore {
  create(input: { taskId: string; authorId: string; body: string }): Promise<CommentRecord>;

  /** Oldest first. */
  list(options: { taskId: string; offset: number; limit: number }): Promise<CommentRecord[]>;

  count(taskId: string): Promise<number>;

  findById(taskId: string, commentId: string): Promise<CommentRecord | null>;

  /** Changes the text and stamps `editedAt`. */
  updateBody(
    taskId: string,
    commentId: string,
    body: string,
    editedAt: Date,
  ): Promise<CommentRecord | null>;

  /** True if a comment was deleted. */
  delete(taskId: string, commentId: string): Promise<boolean>;

  /** Removes every comment of a task (when the task is deleted). */
  deleteByTask(taskId: string): Promise<void>;
}
