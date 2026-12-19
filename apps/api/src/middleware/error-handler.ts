import type { ApiErrorBody } from '@app/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError, NotFoundError } from '../lib/errors.js';

/** Catches any request that no route handled. */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new NotFoundError(`Route not found: ${req.method} ${req.path}`));
};

interface HttpLikeError {
  status: number;
  expose?: boolean;
  message: string;
}

/** Errors raised by Express itself, e.g. malformed JSON (400) or a too-large body (413). */
function isClientHttpError(err: unknown): err is HttpLikeError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    typeof err.status === 'number' &&
    err.status >= 400 &&
    err.status < 500
  );
}

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (isClientHttpError(err)) {
    return new AppError(
      err.status,
      err.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST',
      err.expose ? err.message : 'Bad request',
    );
  }
  // Unknown failure: never reveal internals to the client
  return new AppError(500, 'INTERNAL_ERROR', 'Something went wrong');
}

// Express recognises an error handler by its four parameters, so `_next` must stay.
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const appError = toAppError(err);

  if (appError.statusCode >= 500) {
    // 4xx are already logged by the request logger; real failures get the full error
    req.log.error({ err }, 'Unhandled error');
  }

  const body: ApiErrorBody = {
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details !== undefined && { details: appError.details }),
      requestId: String(req.id),
    },
  };

  res.status(appError.statusCode).json(body);
};
