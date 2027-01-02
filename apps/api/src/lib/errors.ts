import type { ErrorCode } from '@app/shared';

/**
 * An error we expect and know how to describe to the client.
 * Throw one of these anywhere in a request and the error handler turns it into
 * a consistent JSON response. Anything that is not an AppError becomes a generic 500.
 */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', details?: unknown) {
    super(400, 'BAD_REQUEST', message, details);
  }
}

export class ValidationError extends AppError {
  constructor(details: unknown, message = 'Validation failed') {
    super(400, 'VALIDATION_ERROR', message, details);
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHENTICATED', message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to do that') {
    super(403, 'FORBIDDEN', message);
  }
}

/** Also used for records that belong to another tenant: they simply do not exist for you. */
export class NotFoundError extends AppError {
  constructor(message = 'Not found') {
    super(404, 'NOT_FOUND', message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflict', details?: unknown) {
    super(409, 'CONFLICT', message, details);
  }
}

export class RateLimitedError extends AppError {
  constructor(message = 'Too many requests, please try again later') {
    super(429, 'RATE_LIMITED', message);
  }
}

/** The plan does not allow this (402): the message says what to upgrade to. */
export class PlanLimitError extends AppError {
  constructor(message: string) {
    super(402, 'PLAN_LIMIT', message);
  }
}

/** A feature that is not set up on this server (503). */
export class ServiceUnavailableError extends AppError {
  constructor(message = 'This feature is not available right now') {
    super(503, 'UNAVAILABLE', message);
  }
}
