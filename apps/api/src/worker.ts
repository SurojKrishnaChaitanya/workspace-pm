import { loadEnv } from './config/env.js';
import { createMailTransport } from './auth/mail-provider.js';
import { connectMongo, disconnectMongo } from './db/mongo.js';
import { createJobHandlers } from './jobs/email-job.js';
import { createMongoJobQueue, initJobModels } from './jobs/mongo-queue.js';
import { startWorker } from './jobs/worker.js';
import { createLogger } from './lib/logger.js';

/**
 * The job worker on its own, without the web server: run it as a second process when the API
 * is started with RUN_WORKER=false. Several workers can run at once; each job goes to one.
 */
const env = loadEnv();
const logger = createLogger(env);

async function main() {
  await connectMongo(env.MONGODB_URI, logger);
  await initJobModels();

  const worker = startWorker({
    queue: createMongoJobQueue(),
    handlers: createJobHandlers(createMailTransport(env, logger)),
    logger,
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    void worker
      .stop()
      .then(() => disconnectMongo())
      .finally(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});

void main();
