import type { ApiErrorBody, ErrorCode } from '@app/shared';

/** A failed API call, in one shape: what the server said, or NETWORK if it never answered. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'NETWORK',
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface FieldProblem {
  in: string;
  path: string;
  message: string;
}

/** For VALIDATION_ERROR: { fieldName: "message" } so a form can show each message by its field. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || error.code !== 'VALIDATION_ERROR') return {};
  if (!Array.isArray(error.details)) return {};

  const result: Record<string, string> = {};
  for (const problem of error.details as FieldProblem[]) {
    if (problem.in === 'body' && problem.path && !(problem.path in result)) {
      result[problem.path] = problem.message;
    }
  }
  return result;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
}

// The login (access) cookie lasts 15 minutes. When it runs out, the long-lived refresh cookie
// quietly gets a new one. Several calls failing at once share ONE refresh, because every refresh
// rotates the token and a second parallel one would look like a stolen token to the server.
let refreshing: Promise<boolean> | null = null;

function refreshSession(): Promise<boolean> {
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Calls here never trigger a refresh: they ARE the login flow, and a 401 means "wrong credentials". */
const NO_REFRESH =
  /^\/api\/auth\/(login|signup|refresh|logout|forgot-password|reset-password|verify-email)$/;

/** Called when the session is definitely over (refresh failed), so the app can show the login page. */
let onSessionExpired: () => void = () => undefined;
export function setSessionExpiredHandler(handler: () => void): void {
  onSessionExpired = handler;
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  try {
    return await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'include',
      headers: options.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK',
      'Cannot reach the server. Check your connection and try again.',
    );
  }
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let res = await send(path, options);

  if (res.status === 401 && !NO_REFRESH.test(path)) {
    if (await refreshSession()) {
      res = await send(path, options); // one retry, never a loop
    }
    if (res.status === 401) onSessionExpired();
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }

  if (!res.ok) {
    const body = json as Partial<ApiErrorBody> | undefined;
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'INTERNAL_ERROR',
      body?.error?.message ?? 'Something went wrong. Please try again.',
      body?.error?.details,
      body?.error?.requestId,
    );
  }
  return json as T;
}
