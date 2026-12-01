import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['packages/contracts/**/*.test.ts', 'packages/runner/**/*.test.ts', 'apps/server/test/unit/**/*.test.ts', 'scripts/test/**/*.test.ts'], testTimeout: 10000 } },
      { test: { name: 'database', include: ['apps/server/test/database/**/*.test.ts'], testTimeout: 20000, fileParallelism: false } },
      { test: { name: 'spike', include: ['packages/sdk-spike/**/*.test.ts'], testTimeout: 20000 } }
    ]
  }
});
