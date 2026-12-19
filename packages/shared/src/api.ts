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
  'INTERNAL_ERROR',
  'RATE_LIMITED',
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
