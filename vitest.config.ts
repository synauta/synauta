// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { defineConfig } from 'vitest/config';

// Unit tests start real agent processes. A busy machine can take more than Vitest's default second to start one, so
// waits get longer; a wait still ends as soon as its condition holds.
const patient = { expect: { poll: { timeout: 8000 } } };

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['packages/contracts/**/*.test.ts', 'packages/runner/**/*.test.ts', 'packages/acp/**/*.test.ts', 'packages/cli/test/**/*.test.ts', 'apps/server/test/unit/**/*.test.ts', 'apps/web/test/**/*.test.ts', 'scripts/test/**/*.test.ts'], testTimeout: 30000, ...patient } },
      { test: { name: 'database', include: ['apps/server/test/database/**/*.test.ts'], globalSetup: ['apps/server/test/database/run-database.ts'], testTimeout: 20000, fileParallelism: false } },
      { test: { name: 'identity', include: ['apps/server/test/integration/**/*.test.ts'], testTimeout: 30000, fileParallelism: false } }
    ]
  }
});
