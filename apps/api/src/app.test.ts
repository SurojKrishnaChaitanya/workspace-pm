import type { ApiErrorBody } from '@app/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createTestAuth } from './test/auth-helpers.js';
import { silentLogger, startTestServer } from './test/helpers.js';
import type { TestServer } from './test/helpers.js';

const CLIENT_URL = 'http://localhost:5173';

describe('app', () => {
  let databaseUp = true;
  let server: TestServer;

  beforeAll(async () => {
    const auth = createTestAuth();
    const app = createApp({
      env: { CLIENT_URL, NODE_ENV: 'test' },
      logger: silentLogger,
      checkDatabase: () => Promise.resolve(databaseUp),
      authService: auth.service,
      workspaceService: auth.workspaces,
      invitationService: auth.invitations,
      tenantServices: auth.tenantServices,
      realtime: auth.realtime,
    });
    server = await startTestServer(app);
  });
  afterAll(async () => {
    await server.close();
  });

  describe('GET /api/health', () => {
    it('reports the process is alive', async () => {
      const res = await fetch(`${server.url}/api/health`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: 'ok' });
    });

    it('stays up even when the database is down', async () => {
      databaseUp = false;
      const res = await fetch(`${server.url}/api/health`);
      databaseUp = true;

      expect(res.status).toBe(200);
    });
  });

  describe('GET /api/health/ready', () => {
    it('is ready when the database answers', async () => {
      const res = await fetch(`${server.url}/api/health/ready`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: 'ready', checks: { database: 'up' } });
    });

    it('returns 503 when the database is down', async () => {
      databaseUp = false;
      const res = await fetch(`${server.url}/api/health/ready`);
      databaseUp = true;

      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: 'unavailable', checks: { database: 'down' } });
    });
  });

  describe('shared behaviour', () => {
    it('returns a JSON error for unknown routes', async () => {
      const res = await fetch(`${server.url}/api/does-not-exist`);
      const body = (await res.json()) as ApiErrorBody;

      expect(res.status).toBe(404);
      expect(body.error.code).toBe('NOT_FOUND');
    });

    it('sends security headers and does not advertise Express', async () => {
      const res = await fetch(`${server.url}/api/health`);

      expect(res.headers.get('x-powered-by')).toBeNull();
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    });

    it('allows the web app origin, with credentials', async () => {
      const res = await fetch(`${server.url}/api/health`, { headers: { Origin: CLIENT_URL } });

      expect(res.headers.get('access-control-allow-origin')).toBe(CLIENT_URL);
      expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    });

    it('does not allow other origins', async () => {
      const res = await fetch(`${server.url}/api/health`, {
        headers: { Origin: 'https://evil.example' },
      });

      expect(res.headers.get('access-control-allow-origin')).not.toBe('https://evil.example');
    });

    it('rejects oversized request bodies', async () => {
      const res = await fetch(`${server.url}/api/anything`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blob: 'x'.repeat(200_000) }),
      });

      expect(res.status).toBe(413);
    });
  });
});
