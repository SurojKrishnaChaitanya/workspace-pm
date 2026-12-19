import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, fieldErrors, request, setSessionExpiredHandler } from './client';
import { failure, installFakeApi, noContent, ok } from '../test/fake-api';
import type { FakeApi } from '../test/fake-api';

describe('api client', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = installFakeApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSessionExpiredHandler(() => undefined);
  });

  it('sends cookies and JSON, and returns the parsed answer', async () => {
    api.on('POST', '/api/things', ok({ id: 1 }));

    const result = await request<{ id: number }>('/api/things', { method: 'POST', body: { a: 1 } });

    expect(result).toEqual({ id: 1 });
    const init = vi.mocked(fetch).mock.calls[0]?.[1];
    expect(init?.credentials).toBe('include');
    expect(init?.body).toBe('{"a":1}');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
  });

  it('returns nothing for 204', async () => {
    api.on('POST', '/api/things', noContent());

    expect(await request('/api/things', { method: 'POST' })).toBeUndefined();
  });

  it('turns an error body into an ApiError with code, message and request id', async () => {
    api.on('GET', '/api/things', failure(409, 'CONFLICT', 'Already there'));

    const error = await request('/api/things').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'Already there',
      requestId: 'req-1',
    });
  });

  it('copes with an error that is not JSON (a proxy page, a crash)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('<html>Bad gateway</html>', { status: 502 }))),
    );

    const error = await request('/api/things').catch((e: unknown) => e);

    expect(error).toMatchObject({ status: 502, code: 'INTERNAL_ERROR' });
    expect((error as ApiError).message).not.toContain('<html>');
  });

  it('reports an unreachable server as NETWORK', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );

    const error = await request('/api/things').catch((e: unknown) => e);

    expect(error).toMatchObject({ status: 0, code: 'NETWORK' });
  });

  describe('renewing an expired login', () => {
    it('refreshes once and repeats the request', async () => {
      let attempts = 0;
      api.on('GET', '/api/things', () =>
        ++attempts === 1 ? failure(401, 'UNAUTHENTICATED', 'expired') : ok({ fine: true }),
      );
      api.on('POST', '/api/auth/refresh', ok({}));

      expect(await request('/api/things')).toEqual({ fine: true });
      expect(api.callsTo('POST', '/api/auth/refresh')).toHaveLength(1);
      expect(api.callsTo('GET', '/api/things')).toHaveLength(2);
    });

    it('gives up after one retry instead of looping, and tells the app the session is over', async () => {
      const expired = vi.fn();
      setSessionExpiredHandler(expired);
      api.on('GET', '/api/things', failure(401, 'UNAUTHENTICATED', 'expired'));
      api.on('POST', '/api/auth/refresh', ok({}));

      await expect(request('/api/things')).rejects.toMatchObject({ status: 401 });

      expect(api.callsTo('GET', '/api/things')).toHaveLength(2);
      expect(expired).toHaveBeenCalledTimes(1);
    });

    it('does not retry when the refresh itself is refused', async () => {
      const expired = vi.fn();
      setSessionExpiredHandler(expired);
      api.on('GET', '/api/things', failure(401, 'UNAUTHENTICATED', 'expired'));
      api.on('POST', '/api/auth/refresh', failure(401, 'UNAUTHENTICATED', 'Invalid session'));

      await expect(request('/api/things')).rejects.toMatchObject({ status: 401 });

      expect(api.callsTo('GET', '/api/things')).toHaveLength(1);
      expect(expired).toHaveBeenCalled();
    });

    it('shares ONE refresh between calls that fail together (each refresh rotates the token)', async () => {
      const seen = new Map<string, number>();
      for (const path of ['/api/a', '/api/b', '/api/c']) {
        api.on('GET', path, () => {
          const n = (seen.get(path) ?? 0) + 1;
          seen.set(path, n);
          return n === 1 ? failure(401, 'UNAUTHENTICATED', 'expired') : ok({ path });
        });
      }
      api.on('POST', '/api/auth/refresh', ok({}));

      const results = await Promise.all(['/api/a', '/api/b', '/api/c'].map((p) => request(p)));

      expect(results).toHaveLength(3);
      expect(api.callsTo('POST', '/api/auth/refresh')).toHaveLength(1);
    });

    it('treats a 401 from login as wrong credentials: no refresh, no "session over"', async () => {
      const expired = vi.fn();
      setSessionExpiredHandler(expired);
      api.on(
        'POST',
        '/api/auth/login',
        failure(401, 'UNAUTHENTICATED', 'Invalid email or password'),
      );

      await expect(request('/api/auth/login', { method: 'POST', body: {} })).rejects.toMatchObject({
        message: 'Invalid email or password',
      });

      expect(api.callsTo('POST', '/api/auth/refresh')).toHaveLength(0);
      expect(expired).not.toHaveBeenCalled();
    });
  });
});

describe('fieldErrors', () => {
  it('maps validation details to field names, first message per field', () => {
    const error = new ApiError(400, 'VALIDATION_ERROR', 'Validation failed', [
      { in: 'body', path: 'email', message: 'Enter a valid email address' },
      { in: 'body', path: 'email', message: 'second message' },
      { in: 'body', path: 'password', message: 'Too short' },
      { in: 'query', path: 'page', message: 'ignored' },
    ]);

    expect(fieldErrors(error)).toEqual({
      email: 'Enter a valid email address',
      password: 'Too short',
    });
  });

  it('is empty for anything else', () => {
    expect(fieldErrors(new ApiError(409, 'CONFLICT', 'x'))).toEqual({});
    expect(fieldErrors(new Error('x'))).toEqual({});
    expect(fieldErrors(new ApiError(400, 'VALIDATION_ERROR', 'x', 'not a list'))).toEqual({});
  });
});
