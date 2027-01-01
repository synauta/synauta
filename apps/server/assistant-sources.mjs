// SPDX-License-Identifier: AGPL-3.0-only
// Compile the same AGPL command logic into both products without shipping the
// connector, its login handling or its local filesystem adapter in the server.
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('src/assistant-commands', {recursive: true});
for (const name of ['answer', 'loop', 'plan', 'rooms', 'turns', 'waits', 'watch']) {
  await copyFile(`../../packages/cli/src/${name}.ts`, `src/assistant-commands/${name}.ts`);
}
