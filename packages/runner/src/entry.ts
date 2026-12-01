import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// npm bin links and macOS temporary directories can use symlinked paths.
export function isDirectEntry(moduleUrl: string, argument = process.argv[1]) {
  if (!argument) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argument);
  } catch {
    return false;
  }
}
