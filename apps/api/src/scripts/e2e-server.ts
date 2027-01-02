import { createTestAuth } from '../test/auth-helpers.js';
import { createCapturingMailer, seedDemoWorkspace } from './seed-data.js';

/**
 * The API for the browser tests (apps/e2e): the real app and routes, but on in-memory stores
 * and pre-filled with the demo workspace, so a test run needs no database and always starts
 * from the same state. Everything is lost when it stops. Never run this anywhere but on your
 * own machine or in CI: it uses cheap password hashing and is not meant for real data.
 */
const port = Number(process.env.PORT ?? 4000);

const mailer = createCapturingMailer();
const auth = createTestAuth({ mailer, startPlan: 'free' });
const result = await seedDemoWorkspace({
  auth: auth.service,
  workspaces: auth.workspaces,
  invitations: auth.invitations,
  services: auth.tenantServices,
  mailer,
});

auth.app.listen(port, () => {
  console.log(`E2E API on http://localhost:${port} with demo workspace "${result.slug}"`);
});
