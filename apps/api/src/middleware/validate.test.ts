import type { ApiErrorBody } from '@app/shared';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { silentLogger, startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { errorHandler, notFoundHandler } from './error-handler.js';
import { createHttpLogger } from './http-logger.js';
import { validate } from './validate.js';

const createProject = z.object({ name: z.string().trim().min(1, 'Name is required') });
const listQuery = z.object({ page: z.coerce.number().int().min(1).default(1) });

function buildApp() {
  const app = express();
  app.use(createHttpLogger(silentLogger));
  app.use(express.json());

  app.post('/projects', validate({ body: createProject }), (req, res) => {
    res.json({ received: req.body });
  });
  app.get('/projects', validate({ query: listQuery }), (req, res) => {
    res.json({ page: req.query.page, type: typeof req.query.page });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

async function postJson(url: string, payload: unknown) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

describe('validate middleware', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer(buildApp());
  });
  afterAll(async () => {
    await server.close();
  });

  it('passes valid input through, with the cleaned-up values', async () => {
    const res = await postJson(`${server.url}/projects`, { name: '  Website  ' });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: { name: 'Website' } });
  });

  it('rejects invalid input with a list of problems', async () => {
    const res = await postJson(`${server.url}/projects`, { name: '   ' });
    const body = (await res.json()) as ApiErrorBody;

    expect(res.status).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details).toEqual([{ in: 'body', path: 'name', message: 'Name is required' }]);
  });

  it('rejects a missing body', async () => {
    const res = await fetch(`${server.url}/projects`, { method: 'POST' });

    expect(res.status).toBe(400);
  });

  it('converts and defaults query parameters', async () => {
    const withPage = await (await fetch(`${server.url}/projects?page=3`)).json();
    const withoutPage = await (await fetch(`${server.url}/projects`)).json();

    expect(withPage).toEqual({ page: 3, type: 'number' });
    expect(withoutPage).toEqual({ page: 1, type: 'number' });
  });

  it('rejects an invalid query parameter', async () => {
    const res = await fetch(`${server.url}/projects?page=abc`);

    expect(res.status).toBe(400);
  });
});
