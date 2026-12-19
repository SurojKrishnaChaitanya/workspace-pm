import type { ApiErrorBody } from '@app/shared';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError } from '../lib/errors.js';
import { silentLogger, startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { errorHandler, notFoundHandler } from './error-handler.js';
import { createHttpLogger } from './http-logger.js';

function buildApp() {
  const app = express();
  app.use(createHttpLogger(silentLogger));
  app.use(express.json());

  app.get('/forbidden', () => {
    throw new ForbiddenError();
  });
  app.get('/conflict', () => {
    throw new ConflictError('Email already in use', { field: 'email' });
  });
  app.get('/crash', () => {
    throw new Error('database password is hunter2');
  });
  // Express 5 forwards rejected promises to the error handler automatically
  app.get('/async-crash', async () => {
    await Promise.resolve();
    throw new Error('async failure');
  });
  app.post('/echo', (req, res) => {
    res.json(req.body);
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

describe('error handling', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer(buildApp());
  });
  afterAll(async () => {
    await server.close();
  });

  it('turns an AppError into its status and the shared error shape', async () => {
    const res = await fetch(`${server.url}/forbidden`);
    const body = (await res.json()) as ApiErrorBody;

    expect(res.status).toBe(403);
    expect(body.error.code).toBe('FORBIDDEN');
    expect(body.error.requestId).toBeTruthy();
  });

  it('includes details when an error carries them', async () => {
    const res = await fetch(`${server.url}/conflict`);
    const body = (await res.json()) as ApiErrorBody;

    expect(res.status).toBe(409);
    expect(body.error.details).toEqual({ field: 'email' });
  });

  it('hides internal details of unexpected errors', async () => {
    const res = await fetch(`${server.url}/crash`);
    const text = await res.text();
    const body = JSON.parse(text) as ApiErrorBody;

    expect(res.status).toBe(500);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).toBe('Something went wrong');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('stack');
  });

  it('handles errors thrown inside async handlers', async () => {
    const res = await fetch(`${server.url}/async-crash`);

    expect(res.status).toBe(500);
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await fetch(`${server.url}/nope`);
    const body = (await res.json()) as ApiErrorBody;

    expect(res.status).toBe(404);
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('returns 400, not 500, for malformed JSON', async () => {
    const res = await fetch(`${server.url}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{ this is not json',
    });
    const body = (await res.json()) as ApiErrorBody;

    expect(res.status).toBe(400);
    expect(body.error.code).toBe('BAD_REQUEST');
  });

  it('puts the same request id in the header and the error body', async () => {
    const res = await fetch(`${server.url}/forbidden`);
    const body = (await res.json()) as ApiErrorBody;

    expect(res.headers.get('x-request-id')).toBe(body.error.requestId);
  });

  it('reuses a safe request id sent by the caller', async () => {
    const res = await fetch(`${server.url}/forbidden`, {
      headers: { 'X-Request-Id': 'trace-abc-12345' },
    });
    const body = (await res.json()) as ApiErrorBody;

    expect(body.error.requestId).toBe('trace-abc-12345');
  });

  it('ignores an unsafe request id and makes its own', async () => {
    const res = await fetch(`${server.url}/forbidden`, {
      headers: { 'X-Request-Id': 'bad id with spaces!' },
    });
    const body = (await res.json()) as ApiErrorBody;

    expect(body.error.requestId).not.toBe('bad id with spaces!');
  });
});
