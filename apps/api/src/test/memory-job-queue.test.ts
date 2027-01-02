import { createClock, describeJobQueueContract } from './job-queue-contract.js';
import { createMemoryJobQueue } from './memory-job-queue.js';

describeJobQueueContract('Memory job queue', () => {
  const clock = createClock();
  return Promise.resolve({ queue: createMemoryJobQueue({ now: clock.now }), clock });
});
