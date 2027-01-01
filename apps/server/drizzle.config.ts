// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { defineConfig } from 'drizzle-kit';
export default defineConfig({dialect: 'postgresql', schema: './src/schema.ts', out: './migrations', strict: true});
