import { z } from 'zod';

/**
 * Live updates. The server tells every open browser in a workspace THAT something changed, never
 * WHAT the new content is: a message holds a kind of thing and some ids, nothing else. The browser
 * then asks the normal API for the fresh data, which checks permissions as always. So a live
 * message can never leak anything, whatever its content.
 */
export const REALTIME_RESOURCES = [
  'workspace',
  'members',
  'invitations',
  'projects',
  'tasks',
  'comments',
  'labels',
  /** Something changed that no more specific message covers: refresh everything */
  'all',
] as const;
export type RealtimeResource = (typeof REALTIME_RESOURCES)[number];

const id = z.string().min(1).max(64);

export const realtimeChangeSchema = z.object({
  resource: z.enum(REALTIME_RESOURCES),
  projectId: id.optional(),
  taskId: id.optional(),
  /** For members: the person the change is about */
  userId: id.optional(),
  /** For members: that person is no longer in the workspace */
  removed: z.boolean().optional(),
});
export type RealtimeChange = z.infer<typeof realtimeChangeSchema>;
