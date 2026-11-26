#!/usr/bin/env bun
/**
 * End-to-end check of the gateway as a client sees it, without any real account.
 *
 *   bun run e2e:mock
 *
 * Starts the real server (scripts/serve-mock.ts -> src/index.ts serve) in
 * headless Chromium against test/fixtures/mock-chat.html, then talks to it over
 * HTTP only: health, models, non-stream and stream completions, a configured
 * model, conversation reuse, debug routes (including while a completion runs),
 * and auth off / on / key file / broken key file. Exits non-zero on any failure.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

declare const Bun: {
  serve(options: { hostname: string; port: number; fetch: (request: Request) => Promise<Response> }): {
    port: number;
    stop(force?: boolean): void;
  };
};

const root = path.resolve(import.meta.dirname, '..');
const fixture = readFileSync(path.join(root, 'test/fixtures/mock-chat.html'), 'utf8');
const work = mkdtempSync(path.join(tmpdir(), 'webai-e2e-'));

// The harness picks the fixture's behavior for the next page load (each new chat reloads the page).
let mode = 'instant';
// `slow` page loads take 1.5 s; counting them in flight shows whether two operations share the page at once.
let slowInFlight = 0;
let slowMaxInFlight = 0;
const pageServer = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/chat') return new Response('not found', { status: 404 });
    if (!url.searchParams.has('mode')) return Response.redirect(`${url.origin}/chat?mode=${mode}`, 302);
    if (url.searchParams.get('mode') === 'slow') {
      slowInFlight += 1;
      slowMaxInFlight = Math.max(slowMaxInFlight, slowInFlight);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      slowInFlight -= 1;
    }
    return new Response(fixture, { headers: { 'content-type': 'text/html' } });
  },
});
const chatUrl = `http://127.0.0.1:${pageServer.port}/chat`;

const configFile = path.join(work, 'gateway.config.json');
writeFileSync(
  configFile,
  JSON.stringify({
    sites: {
      copilot: {
        model: 'Deep',
        minDelayMs: 0,
        settleMs: 300,
        pollMs: 50,
        readyTimeoutMs: 5_000,
        firstTokenTimeoutMs: 10_000,
        selectors: {
          input: ['#composer'],
          send: ['#send'],
          stop: ['#stop'],
          assistant: ['#log .assistant'],
          loggedOut: ['#signin'],
          loggedIn: ['#app'],
          humanChallenge: ['#challenge'],
          errorBanner: ['#error'],
          modelOpen: ['#models-button'],
          model: ['#models .option'],
        },
      },
    },
  }),
);

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });

type Gateway = { base: string; child: ChildProcess; output: () => string };

async function startGateway(env: Record<string, string>): Promise<Gateway> {
  const port = await freePort();
  let output = '';
  const child = spawn(process.execPath, ['scripts/serve-mock.ts'], {
    cwd: root,
    env: {
      ...process.env,
      API_KEY: '',
      API_KEY_FILE: '',
      HOST: '127.0.0.1',
      PORT: String(port),
      HEADLESS: 'true',
      PROFILE_DIR: path.join(work, 'profiles'),
      DEBUG_DIR: path.join(work, 'debug'),
      CONFIG_FILE: configFile,
      LOG_LEVEL: 'silent',
      MOCK_CHAT_URL: chatUrl,
      ...env,
    },
  });
  child.stdout?.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr?.on('data', (chunk) => {
    output += chunk;
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const deadline = Date.now() + 20_000;
  while (!/listening on/.test(output)) {
    if (child.exitCode !== null || Date.now() > deadline) {
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 500))]);
      return { base: '', child, output: () => output };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { base: `http://127.0.0.1:${port}`, child, output: () => output };
}

async function stopGateway(gateway: Gateway): Promise<void> {
  if (gateway.child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => gateway.child.once('exit', () => resolve()));
  gateway.child.kill('SIGTERM');
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
  if (gateway.child.exitCode === null) gateway.child.kill('SIGKILL');
}

const results: { check: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail: string): void {
  results.push({ check: name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
}

// biome-ignore lint/suspicious/noExplicitAny: test harness reads loosely shaped JSON bodies.
const json = async (response: Response) => (await response.json()) as Record<string, any>;
const chat = (base: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ model: 'copilot', messages: [{ role: 'user', content: 'hi' }], ...body }),
  });

async function readSse(response: Response) {
  const text = await response.text();
  const events = text
    .split('\n\n')
    .map((block) => block.replace(/^data: /, '').trim())
    .filter(Boolean);
  const done = events.at(-1) === '[DONE]';
  const parsed = events.filter((event) => event !== '[DONE]').map((event) => JSON.parse(event));
  const content = parsed
    .map((event) => event.choices?.[0]?.delta?.content ?? '')
    .filter((piece: string) => piece)
    .join('');
  const contentChunks = parsed.filter((event) => event.choices?.[0]?.delta?.content).length;
  const error = parsed.find((event) => event.error)?.error;
  return { content, contentChunks, done, error, finish: parsed.at(-1)?.choices?.[0]?.finish_reason };
}

try {
  // 1. Auth off: the default localhost mode.
  {
    const gateway = await startGateway({});
    const { base } = gateway;
    check('auth off: server starts', !!base, base || gateway.output().slice(-300));
    if (base) {
      const health = await json(await fetch(`${base}/health`));
      check('auth off: /health', health.authentication === 'disabled', JSON.stringify(health));

      const models = await json(await fetch(`${base}/v1/models`));
      const ids = (models.data as { id: string }[]).map((model) => model.id);
      check('/v1/models lists copilot', ids.includes('copilot'), `${ids.length} models`);

      mode = 'model';
      const configured = await chat(base, {});
      const configuredBody = await json(configured);
      const answer = configuredBody.choices?.[0]?.message?.content;
      check(
        'non-stream completion + configured model',
        configured.status === 200 && answer === 'model:Deep',
        `HTTP ${configured.status}, content ${JSON.stringify(answer)}`,
      );

      mode = 'markup';
      const streamed = await readSse(await chat(base, { stream: true }));
      const expected = 'Hello **world**\n\n```js\nconst x = 1;\n```';
      check(
        'stream completion with markdown re-render',
        streamed.content === expected && streamed.done && streamed.finish === 'stop' && streamed.contentChunks > 1,
        `${streamed.contentChunks} chunks, joined ${JSON.stringify(streamed.content)}, [DONE]=${streamed.done}`,
      );

      mode = 'replace';
      const rewritten = await readSse(await chat(base, { stream: true }));
      check(
        'stream rewrite is reported, not silent',
        rewritten.error?.code === 'stream_rewritten' && rewritten.done,
        `error ${rewritten.error?.code ?? 'none'} after ${JSON.stringify(rewritten.content)}`,
      );
      mode = 'replace';
      const rewrittenPlain = await json(await chat(base, {}));
      check(
        'same rewrite non-stream returns the final answer',
        rewrittenPlain.choices?.[0]?.message?.content === 'second answer',
        JSON.stringify(rewrittenPlain.choices?.[0]?.message?.content ?? rewrittenPlain.error),
      );

      mode = 'instant';
      const conversation = { 'x-conversation-id': 'e2e-1' };
      const turn1 = await chat(base, {}, conversation);
      const turn2 = await chat(base, { messages: [{ role: 'user', content: 'again' }] }, conversation);
      const conversations = await json(await fetch(`${base}/debug/conversations`));
      check(
        'conversation reuse over two turns',
        turn1.status === 200 && turn2.status === 200 && conversations.active === 1,
        `turns ${turn1.status}/${turn2.status}, active ${conversations.active}`,
      );
      const reset = await json(await fetch(`${base}/debug/conversations/copilot/e2e-1`, { method: 'DELETE' }));
      check('DELETE /debug/conversations resets it', reset.reset === true, JSON.stringify(reset));

      const sites = await json(await fetch(`${base}/debug/sites`));
      check('/debug/sites', sites.copilot?.recent?.length >= 5, `copilot recent=${sites.copilot?.recent?.length}`);

      mode = 'instant';
      const status = await json(await fetch(`${base}/debug/copilot/check`, { method: 'POST' }));
      check('/debug/copilot/check on the mock page', status.status === 'ok', JSON.stringify(status));
      const selectors = await fetch(`${base}/debug/copilot/selectors`);
      check('/debug/copilot/selectors', selectors.status === 200, `HTTP ${selectors.status}`);
      const capture = await json(await fetch(`${base}/debug/copilot/capture`, { method: 'POST' }));
      check('/debug/copilot/capture', typeof capture.path === 'string', String(capture.path));

      // A slow streaming reply (about 3 s) keeps the site busy; debug must not touch the page meanwhile.
      mode = 'stream';
      const slow = chat(base, {});
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const busy = await fetch(`${base}/debug/copilot/check`, { method: 'POST' });
      const busyBody = await json(busy);
      const slowResponse = await slow;
      const slowBody = await json(slowResponse);
      check(
        'debug check during a completion is refused',
        busy.status === 400 && /busy/.test(busyBody.error?.message ?? '') && slowResponse.status === 200,
        `check HTTP ${busy.status}; completion HTTP ${slowResponse.status} ${JSON.stringify(slowBody.choices?.[0]?.message?.content)}`,
      );
      // The other order: a completion sent while a status check is loading the page must wait for it.
      mode = 'slow';
      const slowCheck = fetch(`${base}/debug/copilot/check`, { method: 'POST' }).then(json);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const during = await chat(base, {});
      const checkResult = await slowCheck;
      check(
        'completion sent during a debug check waits for it',
        slowMaxInFlight === 1 && checkResult.status === 'ok' && during.status === 200,
        `page loads at once: ${slowMaxInFlight}; check ${JSON.stringify(checkResult.status)}; completion HTTP ${during.status}`,
      );

      const release = await fetch(`${base}/debug/copilot/release`, { method: 'POST' });
      check('/debug/copilot/release', release.status === 200, `HTTP ${release.status}`);
      mode = 'instant';
      const afterRelease = await chat(base, {});
      check(
        'completion after release relaunches the browser',
        afterRelease.status === 200,
        `HTTP ${afterRelease.status}`,
      );
    }
    await stopGateway(gateway);
  }

  // 2. Auth on with API_KEY.
  {
    const gateway = await startGateway({ API_KEY: 'e2e-key' });
    const { base } = gateway;
    check('API_KEY: server starts', !!base, base || gateway.output().slice(-300));
    if (base) {
      const health = await json(await fetch(`${base}/health`));
      const anonymous = await fetch(`${base}/v1/models`);
      const anonymousDebug = await fetch(`${base}/debug/sites`);
      const wrong = await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer nope' } });
      const right = await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer e2e-key' } });
      check(
        'API_KEY: 401 without/with wrong key, 200 with key',
        health.authentication === 'required' &&
          anonymous.status === 401 &&
          anonymousDebug.status === 401 &&
          wrong.status === 401 &&
          right.status === 200,
        `health=${health.authentication} none=${anonymous.status} debug=${anonymousDebug.status} wrong=${wrong.status} right=${right.status}`,
      );
      mode = 'instant';
      const completion = await chat(base, {}, { 'x-api-key': 'e2e-key' });
      check('API_KEY: completion with x-api-key', completion.status === 200, `HTTP ${completion.status}`);
    }
    await stopGateway(gateway);
  }

  // 3. Auth on with a key file.
  {
    const keyFile = path.join(work, 'api_key');
    writeFileSync(keyFile, 'file-key\n', { mode: 0o600 });
    const gateway = await startGateway({ API_KEY_FILE: keyFile });
    const { base } = gateway;
    if (base) {
      const anonymous = await fetch(`${base}/v1/models`);
      const right = await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer file-key' } });
      check(
        'API_KEY_FILE: key from file is required',
        anonymous.status === 401 && right.status === 200,
        `none=${anonymous.status} right=${right.status}`,
      );
    } else check('API_KEY_FILE: server starts', false, gateway.output().slice(-300));
    await stopGateway(gateway);
  }

  // 4. A key file that was asked for but is missing must not start an open server.
  {
    const gateway = await startGateway({ API_KEY_FILE: path.join(work, 'missing_key') });
    check(
      'missing API_KEY_FILE refuses to start',
      !gateway.base && gateway.child.exitCode === 1 && /Refusing to start/.test(gateway.output()),
      `exit ${gateway.child.exitCode}: ${gateway.output().trim().split('\n')[0]}`,
    );
    await stopGateway(gateway);
  }
} finally {
  pageServer.stop(true);
  rmSync(work, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
