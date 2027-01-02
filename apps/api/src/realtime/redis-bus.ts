import { randomUUID } from 'node:crypto';
import { realtimeChangeSchema } from '@app/shared';
import type { RealtimeChange } from '@app/shared';
import { Redis } from 'ioredis';
import { z } from 'zod';
import type { Logger } from '../lib/logger.js';
import { createMemoryBus } from './bus.js';
import type { RealtimeBus } from './bus.js';

const messageSchema = z.object({
  origin: z.string(),
  workspaceId: z.string().min(1).max(64),
  change: realtimeChangeSchema,
});

export const DEFAULT_CHANNEL = 'taskhive:realtime';

export interface RedisBusOptions {
  /** For publishing. The same client the rate limiters use: it fails fast when Redis is down. */
  publisher: Pick<Redis, 'publish'>;
  /** Where to connect the listening connection (Redis needs a connection of its own for that) */
  url: string;
  logger: Pick<Logger, 'warn' | 'info'>;
  /** Separate channels keep tests, or two apps sharing one Redis, apart */
  channel?: string;
}

/**
 * Live updates across several API servers. Every change is delivered at once to the browsers
 * connected to THIS server, and also published on a Redis channel; every other server hears it
 * there and delivers it to its own browsers. A message carries the sending server's id so that a
 * server ignores its own message coming back (no doubles).
 *
 * If Redis is down, browsers on this server still get everything that happens on this server;
 * only changes made through other servers are missed, and those browsers refresh everything when
 * their connection is next renewed (at the latest when their login token expires).
 */
export function createRedisBus({
  publisher,
  url,
  logger,
  channel = DEFAULT_CHANNEL,
}: RedisBusOptions): RealtimeBus {
  const origin = randomUUID();
  const local = createMemoryBus();

  // retryStrategy: keep trying forever, calmly. The offline queue stays on (the default) so the
  // subscribe command waits for the connection instead of failing.
  const subscriber = new Redis(url, {
    retryStrategy: (attempt) => Math.min(attempt * 200, 5000),
    connectTimeout: 5000,
  });

  let lastWarning = 0;
  const warnOnce = (message: string, error: string) => {
    if (Date.now() - lastWarning < 30_000) return;
    lastWarning = Date.now();
    logger.warn({ error }, message);
  };

  subscriber.on('error', (err: Error) =>
    warnOnce('Live updates: Redis is unreachable; updates only reach this server', err.message),
  );
  subscriber.on('ready', () => logger.info('Live updates: listening on Redis'));
  subscriber
    .subscribe(channel)
    .catch((err: Error) => warnOnce('Live updates: subscribe failed', err.message));

  subscriber.on('message', (received: string, raw: string) => {
    if (received !== channel) return;
    let parsed: z.infer<typeof messageSchema>;
    try {
      const result = messageSchema.safeParse(JSON.parse(raw));
      if (!result.success) return; // not ours, or damaged: ignore
      parsed = result.data;
    } catch {
      return;
    }
    if (parsed.origin === origin) return; // our own message, already delivered
    local.publish(parsed.workspaceId, parsed.change);
  });

  return {
    publish(workspaceId: string, change: RealtimeChange) {
      local.publish(workspaceId, change);
      publisher
        .publish(channel, JSON.stringify({ origin, workspaceId, change }))
        .catch((err: Error) =>
          warnOnce(
            'Live updates: could not reach Redis; updates only reach this server',
            err.message,
          ),
        );
    },

    subscribe: local.subscribe,

    async close() {
      await local.close();
      subscriber.disconnect();
    },
  };
}
