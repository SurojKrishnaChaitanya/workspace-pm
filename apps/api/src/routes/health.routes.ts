import { Router } from 'express';

export interface HealthDeps {
  checkDatabase: () => Promise<boolean>;
}

export function createHealthRouter({ checkDatabase }: HealthDeps) {
  const router = Router();

  // Liveness: is the process up? Never touches the database.
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Readiness: can it actually serve traffic? 503 tells a load balancer to wait.
  router.get('/health/ready', async (_req, res) => {
    const databaseUp = await checkDatabase();
    res.status(databaseUp ? 200 : 503).json({
      status: databaseUp ? 'ready' : 'unavailable',
      checks: { database: databaseUp ? 'up' : 'down' },
    });
  });

  return router;
}
