// import { defineConfig } from 'vitest/config';

// export default defineConfig({
//   test: {
//     fileParallelism: false,
//     pool: 'forks',
//     hookTimeout: 60_000,
//     testTimeout: 30_000,
//   },
// });

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.integration.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          include: ['src/**/*.integration.test.ts'],
          fileParallelism: false,
          pool: 'forks',
          hookTimeout: 60_000,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
