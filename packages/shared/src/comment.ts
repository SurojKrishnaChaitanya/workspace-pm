import { z } from 'zod';

export const COMMENT_MAX_LENGTH = 5000;
export const DEFAULT_COMMENT_PAGE_SIZE = 50;
export const MAX_COMMENT_PAGE_SIZE = 200;

const commentBodySchema = z
  .string()
  .trim()
  .min(1, 'Comment cannot be empty')
  .max(COMMENT_MAX_LENGTH, `Comment must be at most ${COMMENT_MAX_LENGTH} characters`);

export const createCommentSchema = z.object({ body: commentBodySchema });
export type CreateCommentInput = z.infer<typeof createCommentSchema>;

export const updateCommentSchema = z.object({ body: commentBodySchema });
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>;

export const listCommentsQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_COMMENT_PAGE_SIZE)
    .default(DEFAULT_COMMENT_PAGE_SIZE),
  /** How many comments to skip, counting from the oldest. */
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListCommentsQuery = z.infer<typeof listCommentsQuerySchema>;

export interface Comment {
  id: string;
  taskId: string;
  /** The user who wrote it (see the member list for their name; they may have left). */
  authorId: string;
  body: string;
  createdAt: string;
  /** Set once the author has changed the text. */
  editedAt: string | null;
}

export interface CommentResponse {
  comment: Comment;
}

export interface CommentListResponse {
  /** Oldest first. */
  comments: Comment[];
  /** All comments on the task, not just this page. */
  total: number;
}
