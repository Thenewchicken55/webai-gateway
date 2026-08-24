import { serve } from '@hono/node-server';
import { config } from './config.js';
import { login } from './browser/context.js';
import { createApp } from './server/routes.js';

const command = process.argv[2] ?? 'serve';
if (command === 'login') {
  try {
    await login(process.argv[3] ?? 'copilot');
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
} else if (command === 'serve') {
  serve({ fetch: createApp().fetch, hostname: config.host, port: config.port }, (info) => {
    console.log(`Copilot GUI API listening on http://${info.address}:${info.port}`);
  });
} else {
  console.error(`Unknown command: ${command}`);
  process.exitCode = 1;
}
