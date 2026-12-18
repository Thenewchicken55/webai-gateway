#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { closeAll, findBrowser, login, sanitizeProfile } from './browser/browser.js';
import { captureProvider, checkProvider, selectorReport } from './browser/web-ai.js';
import { config, enabledProviderIds, listedModelIds, writeApiKeyFile } from './config.js';
import { closeConversations } from './conversations.js';
import { logEvent } from './log.js';
import { providerIds, providers, resolveProvider, type ProviderId } from './providers.js';
import { listen } from './server/listen.js';
import { createApp } from './server/routes.js';

const version = (() => {
  try {
    return (
      (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }).version ??
      '0.0.0'
    );
  } catch {
    return '0.0.0';
  }
})();

const usage = `webai-gateway ${version}

Usage:
  bun start                      start the OpenAI-compatible API (default)
  bun run login <provider> [profile]  open a headed browser to sign in
  bun run check [--profile <name>] [provider...]  report login/challenge state
  bun run doctor [--profile <name>] <provider>|--all  status, selector report and artifacts
  bun run models                 list provider ids
  bun run keygen                 write an API key file (mode 600)
  bun run gateway --version      print the version
  bun run gateway --help         show this message

Providers: ${providerIds().join(', ')}
Routed:   auto  (spreads requests over all enabled providers, fails over on limits)
Docs: README.md, docs/GETTING_STARTED.md, docs/OPENCODE.md`;

const [command = 'serve', ...args] = process.argv.slice(2);
const fail = (message: string) => {
  console.error(message);
  process.exitCode = 1;
};

/** Pulls `--profile <name>` / `--profile=<name>` out of a command's arguments. */
const takeProfile = (values: string[]): { profile: string; rest: string[] } => {
  let profile = 'default';
  const rest: string[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === '--profile') {
      profile = sanitizeProfile(values[index + 1]);
      index += 1;
    } else if (value.startsWith('--profile=')) {
      profile = sanitizeProfile(value.slice('--profile='.length));
    } else {
      rest.push(value);
    }
  }
  return { profile, rest };
};

if (command === 'version' || command === '--version' || command === '-v') {
  console.log(version);
} else if (command === 'help' || command === '--help' || command === '-h') {
  console.log(usage);
} else if (command === 'serve') {
  if (config.auth.mode === 'misconfigured') {
    // Auth was asked for; starting without it would expose /v1 and /debug.
    fail(`Refusing to start: ${config.auth.reason}`);
    process.exit(1);
  }
  let browserPath: string | undefined;
  try {
    browserPath = findBrowser();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const app = createApp();
  try {
    const { url } = listen(app.fetch, config.host, config.port);
    console.log(`webai-gateway ${version} listening on ${url}`);
    console.log(`models: ${listedModelIds().join(', ')}`);
    console.log(`browser: ${browserPath ?? "Playwright's bundled Chromium"}`);
    console.log(`profiles: ${config.profileDir}  debug: ${config.debugDir}  auth: ${config.auth.mode}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      fail(`Port ${config.port} is already in use. Stop the other process or start with PORT=8788 bun start.`);
    } else {
      fail(error instanceof Error ? error.message : String(error));
    }
    process.exit(1);
  }

  const shutdown = async (signal: NodeJS.Signals) => {
    logEvent({ event: 'shutdown', signal });
    await closeConversations();
    await closeAll();
    process.exit(0);
  };
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
} else if (command === 'login') {
  try {
    await login(args[0] ?? 'copilot', args[1] ?? 'default');
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
} else if (command === 'check') {
  const { profile, rest } = takeProfile(args);
  let ids: ProviderId[] | undefined;
  try {
    ids = rest.length ? rest.map((arg) => resolveProvider(arg).id) : enabledProviderIds();
  } catch (error) {
    ids = undefined;
    fail(error instanceof Error ? error.message : String(error));
  }
  if (ids) {
    let healthy = true;
    for (const id of ids) {
      const result = await checkProvider(providers[id], profile);
      console.log(JSON.stringify(result));
      if (result.status !== 'ok') healthy = false;
    }
    await closeAll();
    if (!healthy) process.exitCode = 1;
  }
} else if (command === 'doctor') {
  const { profile, rest } = takeProfile(args);
  try {
    const targets =
      rest[0] === '--all' ? enabledProviderIds().map((id) => providers[id]) : [resolveProvider(rest[0] ?? 'copilot')];
    let unhealthy = false;
    for (const provider of targets) {
      const status = await checkProvider(provider, profile);
      console.log(JSON.stringify(status, null, 2));
      if (status.status !== 'ok') {
        unhealthy = true;
        continue;
      }
      console.log(JSON.stringify(await selectorReport(provider, profile), null, 2));
      console.log('artifacts:', await captureProvider(provider, 'doctor', profile));
    }
    await closeAll();
    if (unhealthy) process.exitCode = 1;
  } catch (error) {
    await closeAll();
    fail(error instanceof Error ? error.message : String(error));
  }
} else if (command === 'models') {
  for (const id of listedModelIds()) console.log(id);
} else if (command === 'keygen') {
  const file = writeApiKeyFile();
  console.log(`API key written to ${file} (not printed). Start with: API_KEY=$(cat ${file}) bun start`);
} else {
  fail(
    `Unknown command: ${command}. Use serve, login <provider>, check [provider...], doctor <provider>, models, keygen, version or help.`,
  );
}
