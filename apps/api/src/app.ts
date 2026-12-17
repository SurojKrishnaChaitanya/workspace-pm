import { ROLES } from '../../../packages/shared/src/roles.js';
import express from 'express';

// Placeholder app: proves the workspace wiring works.
// Step 3 replaces this with the real skeleton (config, logging, error handling).
export function createApp() {
  const app = express();

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', roles: ROLES });
  });

  return app;
}
