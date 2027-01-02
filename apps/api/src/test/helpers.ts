import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import { pino } from 'pino';

/** A logger that prints nothing, so test output stays readable. */
export const silentLogger = pino({ level: 'silent' });

export interface TestServer {
  url: string;
  close: () => Promise<void>;
}

/** Starts an Express app on a random free port. */
export async function startTestServer(app: Express): Promise<TestServer> {
  const server: Server = app.listen(0);
  // A slow machine can spend more than Node's default 5 s setting up a test between two
  // requests; the server must not drop the idle connection the test client will reuse
  server.keepAliveTimeout = 120_000;
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        // Open live-update streams would keep the server from stopping
        server.closeAllConnections();
      }),
  };
}
