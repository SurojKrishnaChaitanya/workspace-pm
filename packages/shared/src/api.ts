/**
 * Error contract shared by the API and the web app.
 * Every non-2xx response from the API has the shape of ApiErrorBody.
 */
export const ERROR_CODES = [
  'BAD_REQUEST',
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  /** The plan does not allow this; upgrading would (HTTP 402) */
  'PLAN_LIMIT',
  /** A feature that is switched off on this server, such as billing without Stripe keys (HTTP 503) */
  'UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Extra detail, e.g. the list of invalid fields for VALIDATION_ERROR */
    details?: unknown;
    /** Matches the X-Request-Id response header; quote it when reporting a bug */
    requestId: string;
  };
}
