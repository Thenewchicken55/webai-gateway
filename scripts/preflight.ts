// Loaded before every `bun` command in this repo (bunfig.toml preload).
// Stops with a clear fix when dependencies were never installed, instead of
// a module-resolution error from deep inside a package.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const required = ['hono', 'playwright', 'zod'];
const missing = required.filter((name) => !existsSync(`${root}node_modules/${name}/package.json`));
if (missing.length) {
  console.error(
    `webai-gateway: dependencies are not installed (missing ${missing.join(', ')}).\n` +
      `Run this in ${root} and try again:\n\n  bun install\n`,
  );
  process.exit(1);
}
