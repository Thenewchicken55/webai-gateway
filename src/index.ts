import { serve } from '@hono/node-server';
import { config } from './config.js';
import { login } from './browser/context.js';
import { createApp } from './server/routes.js';

const command = process.argv[2] ?? 'serve';
if (command === 'login') {
  await login();
} else if (command === 'serve') {
  serve({ fetch: createApp().fetch, hostname: config.host, port: config.port }, (info) => {
    console.log(`Copilot GUI API listening on http://${info.address}:${info.port}`);
  });
} else {
  console.error(`Unknown command: ${command}`);
  process.exitCode = 1;
}
