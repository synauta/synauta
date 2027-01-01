// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins: [react()], build:{rolldownOptions:{input:['index.html','console.html']}}, server: {proxy: {'/version':'http://127.0.0.1:18790','/v1': 'http://127.0.0.1:18790', '/auth': 'http://127.0.0.1:18790'}}});
