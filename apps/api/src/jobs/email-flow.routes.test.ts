import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mail } from '../auth/mailer.js';
import { TestClient, createTestAuth, tokenFromMail } from '../test/auth-helpers.js';
import { startTestServer } from '../test/helpers.js';
import type { TestServer } from '../test/helpers.js';
import { createClock } from '../test/job-queue-contract.js';
import { createMemoryJobQueue } from '../test/memory-job-queue.js';
import { createJobHandlers, createQueuedMailer } from './email-job.js';
import { runNextJob } from './worker.js';

/**
 * The real routes with the production wiring: services use the queued mailer, and a worker
 * delivers. Proves signup and invitations keep working when the email provider is down.
 */
let server: TestServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function setup(options: { providerDown?: () => boolean } = {}) {
  const clock = createClock();
  const queue = createMemoryJobQueue({ now: clock.now });
  const delivered: Mail[] = [];
  const transport = {
    send: async (mail: Mail) => {
      if (options.providerDown?.()) throw new Error('provider is down');
      delivered.push(mail);
    },
  };
  const auth = createTestAuth({ mailer: createQueuedMailer(queue) });
  server = await startTestServer(auth.app);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const work = () =>
    runNextJob({ queue, handlers: createJobHandlers(transport), logger, now: clock.now });
  return {
    auth,
    queue,
    clock,
    delivered,
    work,
    client: new TestClient(server.url),
    url: server.url,
  };
}

const signup = (client: TestClient, email: string) =>
  client.post('/api/auth/signup', { name: 'Ada', email, password: 'correct horse battery' });

describe('email through the queue, on the real routes', () => {
  it('signs a person up at once and delivers the verification email when the worker runs', async () => {
    const { client, queue, work, delivered } = await setup();

    const res = await signup(client, 'ada@example.com');
    expect(res.status).toBe(201);
    expect(delivered).toHaveLength(0); // nothing sent during the request
    expect(await queue.counts()).toMatchObject({ pending: 1 });

    expect(await work()).toBe('done');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ to: 'ada@example.com' });

    // ...and the link in that email really verifies the account
    const verify = await client.post('/api/auth/verify-email', {
      token: tokenFromMail(delivered[0]!),
    });
    expect(verify.status).toBe(200);
  });

  it('still signs people up while the provider is down, and the email arrives after it recovers', async () => {
    let down = true;
    const { client, work, clock, delivered } = await setup({ providerDown: () => down });

    expect((await signup(client, 'ada@example.com')).status).toBe(201);
    expect(await work()).toBe('retry');
    expect(delivered).toHaveLength(0);

    down = false;
    clock.advance(30_000);
    expect(await work()).toBe('done');
    expect(delivered).toHaveLength(1);
  });

  it('sends an invitation through the queue as well', async () => {
    const { client, work, delivered, auth, url } = await setup();
    await signup(client, 'owner@example.com');
    await work();
    await client.post('/api/auth/verify-email', { token: tokenFromMail(delivered[0]!) });
    const created = await client.post('/api/workspaces', { name: 'Acme' });
    expect(created.status).toBe(201);

    const invited = await client.post('/api/w/acme/invitations', {
      email: 'new@example.com',
      role: 'member',
    });
    expect(invited.status).toBe(201);
    expect(delivered.some((m) => m.to === 'new@example.com')).toBe(false);

    await work();
    const mail = delivered.find((m) => m.to === 'new@example.com');
    expect(mail?.subject).toContain('invited you');
    expect(auth.sent).toHaveLength(0); // the direct mailer was never used
    expect(url).toContain('http');
  });
});
