import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';
import type { Logger } from '../lib/logger.js';

const SAFE_REQUEST_ID = /^[\w-]{8,64}$/;

/**
 * Logs every request and gives it an id. The id is returned in the X-Request-Id header
 * and included in error bodies, so one request can be traced through the logs.
 */
export function createHttpLogger(logger: Logger) {
  return pinoHttp({
    logger,
    genReqId: (req, res) => {
      const incoming = req.headers['x-request-id'];
      const id =
        typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    // Health checks fire constantly; keep them out of the logs
    autoLogging: { ignore: (req) => req.url?.startsWith('/api/health') ?? false },
  });
}
