import type { ErrorCode, PublicUser } from '@app/shared';
import { vi } from 'vitest';

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

interface Reply {
  status: number;
  body?: unknown;
}

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);

export const ok = (body: unknown): Reply => ({ status: 200, body });
export const created = (body: unknown): Reply => ({ status: 201, body });
export const noContent = (): Reply => ({ status: 204 });
export const failure = (
  status: number,
  code: ErrorCode,
  message: string,
  details?: unknown,
): Reply => ({ status, body: { error: { code, message, details, requestId: 'req-1' } } });

export const aUser = (overrides: Partial<PublicUser> = {}): PublicUser => ({
  id: 'user-1',
  email: 'asha@example.com',
  name: 'Asha',
  emailVerified: true,
  ...overrides,
});

/**
 * Stands in for the whole backend: tests say how "METHOD /path" should answer, and can look at
 * every request that was made. A request nobody prepared an answer for fails the test loudly.
 */
export function installFakeApi() {
  const handlers = new Map<string, Handler>();
  const calls: Call[] = [];
  // The login page asks which outside logins exist; by default none (tests can override)
  handlers.set('GET /api/auth/sso/providers', { status: 200, body: { google: false } });

  const fake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const call: Call = {
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);

    const handler = handlers.get(`${method} ${path}`);
    if (!handler) throw new Error(`Unexpected request: ${method} ${path}`);
    const reply = typeof handler === 'function' ? await handler(call) : handler;

    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fake);

  return {
    calls,
    /** Requests made to this endpoint */
    callsTo: (method: string, path: string) =>
      calls.filter((c) => c.method === method && c.path === path),
    on(method: string, path: string, handler: Handler) {
      handlers.set(`${method} ${path}`, handler);
    },
    /** Logged out: /me says 401 and a refresh attempt fails */
    anonymous() {
      handlers.set('GET /api/auth/me', failure(401, 'UNAUTHENTICATED', 'Authentication required'));
      handlers.set('POST /api/auth/refresh', failure(401, 'UNAUTHENTICATED', 'Invalid session'));
    },
    /** Logged in as this user */
    loggedInAs(user: PublicUser = aUser()) {
      handlers.set('GET /api/auth/me', ok({ user }));
    },
  };
}

export type FakeApi = ReturnType<typeof installFakeApi>;
