import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

describe('GET /api/health', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = createApp().listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
  });

  it('reports ok and exposes the shared roles', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    const body = (await res.json()) as { status: string; roles: string[] };

    expect(res.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.roles).toContain('owner');
  });
});
