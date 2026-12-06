#!/usr/bin/env bun
/**
 * Starts the real gateway (`src/index.ts serve`, the same code path as
 * `bun start`) with the `copilot` provider pointed at a local mock chat page.
 * Only the provider's URL and host are redirected; config, auth, routes,
 * runner, browser and adapter are the shipped code. Used by `scripts/e2e-mock.ts`.
 *
 *   MOCK_CHAT_URL=http://127.0.0.1:9999/chat bun scripts/serve-mock.ts
 */
import { providers } from '../src/providers.js';

const url = process.env.MOCK_CHAT_URL;
if (!url) {
  console.error('Set MOCK_CHAT_URL to the mock chat page (scripts/e2e-mock.ts does this for you).');
  process.exit(1);
}
const mock = providers.copilot as { url: string; newChatUrl?: string; hostSuffixes: string[] };
mock.url = url;
mock.newChatUrl = url;
mock.hostSuffixes = [new URL(url).hostname];

process.argv = [process.argv[0], 'src/index.ts', 'serve'];
await import('../src/index.js');
