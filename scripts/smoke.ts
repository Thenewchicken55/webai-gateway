#!/usr/bin/env bun
/**
 * One-command smoke test against a real, signed-in provider.
 *
 *   bun run login copilot          # once: sign in with your own account in the window
 *   bun run smoke copilot          # starts the gateway if none is running, then checks it
 *
 * Options: --base http://127.0.0.1:8787 (default from HOST/PORT), --profile <name>.
 * Uses API_KEY (or the file named by API_KEY_FILE) when auth is on. Sends four
 * short prompts to the site, spaced by its minDelayMs. Every failed step prints
 * what to do next. Exit code 0 means all steps passed. On failure it prints a
 * diagnostic block (versions, gateway log, page state, artifact paths; no
 * secrets) meant to be pasted whole into a bug report.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { artifactPaths, type FailedStep, renderDiagnostic } from './diagnostic.js';

const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const provider = args.find((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--')) ?? 'copilot';
const base = (option('base') ?? `http://${process.env.HOST ?? '127.0.0.1'}:${process.env.PORT ?? '8787'}`).replace(
  /\/$/,
  '',
);
const profile = option('profile');
const root = path.resolve(import.meta.dirname, '..');

const apiKey = (() => {
  if (process.env.API_KEY?.trim()) return process.env.API_KEY.trim();
  if (!process.env.API_KEY_FILE) return undefined;
  try {
    return readFileSync(path.resolve(process.env.API_KEY_FILE), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
})();
const headers: Record<string, string> = {
  'content-type': 'application/json',
  ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  ...(profile ? { 'x-profile': profile } : {}),
};

const failed: FailedStep[] = [];
const errorTexts: string[] = [];
const extraArtifacts: (string | null | undefined)[] = [];
let gatewayLog = '';
let health: unknown;
const report = (ok: boolean, step: string, detail: string, fix?: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}  ${detail}`);
  if (!ok) {
    failed.push({ step, detail, fix });
    errorTexts.push(detail);
    if (fix) console.log(`      fix: ${fix}`);
  }
  return ok;
};

type Json = { [key: string]: unknown };
const asJson = async (response: Response): Promise<Json> => {
  try {
    return (await response.json()) as Json;
  } catch {
    return {};
  }
};
const errorOf = (body: Json) => (body.error ?? {}) as { code?: string; message?: string };
const contentOf = (body: Json) =>
  ((body.choices as { message?: { content?: string } }[] | undefined)?.[0]?.message?.content ?? '').trim();

const reachable = async () => {
  try {
    return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(2_000) })).ok;
  } catch {
    return false;
  }
};

const debugFetch = async (route: string, method = 'GET') => {
  const response = await fetch(`${base}${route}`, { method, headers, signal: AbortSignal.timeout(90_000) });
  const body = await asJson(response);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${errorOf(body).code ?? ''}`.trim());
  return body;
};

let child: ChildProcess | undefined;
const printDiagnostic = async () => {
  let pageState: Record<string, unknown> | undefined;
  let pageStateError: string | undefined;
  const gatewayUp = await reachable();
  if (gatewayUp && !failed.some((failure) => failure.step === 'models' || failure.step === 'start gateway')) {
    try {
      pageState = await debugFetch(`/debug/${provider}/selectors`);
    } catch (error) {
      pageStateError = String(error instanceof Error ? error.message : error);
    }
    try {
      extraArtifacts.push((await debugFetch(`/debug/${provider}/capture`, 'POST')).path as string | null);
    } catch {
      /* the page may be gone; artifacts from the failure itself are still listed */
    }
  } else {
    pageStateError = gatewayUp ? 'site not available' : 'gateway not reachable';
  }
  console.log(
    renderDiagnostic({
      root,
      provider,
      profile,
      base,
      startedGateway: Boolean(child),
      health,
      failures: failed,
      gatewayLog,
      pageState,
      pageStateError,
      artifacts: artifactPaths(errorTexts, extraArtifacts),
      secrets: [apiKey],
    }),
  );
};

if (!(await reachable())) {
  console.log(`No gateway at ${base}; starting one with \`bun start\` for this run...`);
  const port = new URL(base).port || '8787';
  child = spawn(process.execPath, ['src/index.ts', 'serve'], {
    cwd: root,
    env: { ...process.env, PORT: port, HOST: new URL(base).hostname },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tee = (stream: NodeJS.WriteStream) => (chunk: Buffer) => {
    gatewayLog += chunk.toString();
    if (gatewayLog.length > 200_000) gatewayLog = gatewayLog.slice(-100_000);
    stream.write(chunk);
  };
  child.stdout?.on('data', tee(process.stdout));
  child.stderr?.on('data', tee(process.stderr));
  const deadline = Date.now() + 30_000;
  while (!(await reachable())) {
    if (child.exitCode !== null || Date.now() > deadline) {
      report(
        false,
        'start gateway',
        child.exitCode !== null ? `gateway exited with code ${child.exitCode}` : `no answer on ${base} within 30 s`,
        'see the gateway log below; `bun install` fixes missing or mismatched packages',
      );
      child.kill('SIGTERM');
      await printDiagnostic();
      process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

const chat = async (body: Json, extra: Record<string, string> = {}) => {
  const started = Date.now();
  const response = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...headers, ...extra },
    body: JSON.stringify({ model: provider, ...body }),
  });
  return { response, ms: Date.now() - started };
};

const loginFix = `bun run login ${provider}${profile ? ` ${profile}` : ''}, sign in, close the window, rerun`;
const fixFor = (code?: string) =>
  code === 'needs_login'
    ? loginFix
    : code === 'needs_human'
      ? `solve the challenge in \`bun run login ${provider}\` yourself, then rerun`
      : code === 'adapter_error'
        ? `selectors may have drifted: \`bun run doctor ${provider}\` and see docs/SELECTORS.md`
        : code === 'provider_timeout'
          ? 'the site did not finish in time: is the reply still generating, or a dialog open? raise REQUEST_TIMEOUT_MS or look at the screenshot'
          : code === 'invalid_api_key' || code === 'auth_misconfigured'
            ? 'export the same API_KEY / API_KEY_FILE the server uses'
            : 'check the gateway log and debug/ artifacts';

try {
  const healthBody = await asJson(await fetch(`${base}/health`));
  health = healthBody;
  report(
    healthBody.status === 'ok',
    'health',
    JSON.stringify(healthBody),
    'API_KEY_FILE is set but unreadable: run `bun run keygen` or unset it',
  );

  const modelsResponse = await fetch(`${base}/v1/models`, { headers });
  const models = await asJson(modelsResponse);
  const ids = ((models.data as { id: string }[] | undefined) ?? []).map((model) => model.id);
  const listed = report(
    modelsResponse.ok && ids.includes(provider),
    'models',
    modelsResponse.ok
      ? `${provider} ${ids.includes(provider) ? 'listed' : 'missing'}`
      : `HTTP ${modelsResponse.status}`,
    modelsResponse.ok ? `enable sites.${provider} in gateway.config.json` : fixFor(errorOf(models).code),
  );
  if (!listed) throw new Error('stop');

  const statusResponse = await fetch(`${base}/debug/${provider}/check`, { method: 'POST', headers });
  const status = await asJson(statusResponse);
  if (typeof status.message === 'string') errorTexts.push(status.message);
  extraArtifacts.push(status.debug as string | null | undefined);
  if (
    !report(
      status.status === 'ok',
      'signed in',
      `${JSON.stringify(status.status ?? errorOf(status))}${typeof status.message === 'string' ? ` (${status.message.slice(0, 300)})` : ''}`,
      fixFor(String(status.status)),
    )
  ) {
    throw new Error('stop');
  }

  const plain = await chat({ messages: [{ role: 'user', content: 'Reply with exactly one word: pong' }] });
  const plainBody = await asJson(plain.response);
  report(
    plain.response.ok && /pong/i.test(contentOf(plainBody)),
    'non-stream reply',
    plain.response.ok
      ? `${JSON.stringify(contentOf(plainBody).slice(0, 60))} in ${plain.ms} ms`
      : JSON.stringify(errorOf(plainBody)),
    fixFor(errorOf(plainBody).code),
  );

  const streamed = await chat({
    stream: true,
    messages: [{ role: 'user', content: 'Count from 1 to 5, separated by commas.' }],
  });
  if (!streamed.response.ok) {
    const body = await asJson(streamed.response);
    report(false, 'stream reply', JSON.stringify(errorOf(body)), fixFor(errorOf(body).code));
  } else {
    const events = (await streamed.response.text())
      .split('\n\n')
      .map((block) => block.replace(/^data: /, '').trim())
      .filter(Boolean);
    const parsed = events.filter((event) => event !== '[DONE]').map((event) => JSON.parse(event) as Json);
    const pieces = parsed
      .map((event) => (event.choices as { delta?: { content?: string } }[] | undefined)?.[0]?.delta?.content ?? '')
      .filter(Boolean);
    const failure = parsed.find((event) => event.error)?.error as { code?: string; message?: string } | undefined;
    report(
      !failure && events.at(-1) === '[DONE]' && /1\D+2\D+3\D+4\D+5/.test(pieces.join('')),
      'stream reply',
      failure
        ? `${failure.code}: ${failure.message}`
        : `${pieces.length} chunks, ${JSON.stringify(pieces.join('').slice(0, 60))}`,
      failure?.code === 'stream_rewritten'
        ? 'the page re-rendered streamed text; report it with debug/ artifacts'
        : fixFor(failure?.code),
    );
  }

  const conversation = { 'x-conversation-id': `smoke-${Date.now()}` };
  const first = await chat(
    { messages: [{ role: 'user', content: 'Remember the number 41. Reply with OK.' }] },
    conversation,
  );
  const second = await chat(
    { messages: [{ role: 'user', content: 'Which number did I ask you to remember? Reply with just the number.' }] },
    conversation,
  );
  const secondBody = await asJson(second.response);
  report(
    first.response.ok && second.response.ok && /41/.test(contentOf(secondBody)),
    'conversation keeps context',
    `turns ${first.response.status}/${second.response.status}, ${second.response.ok ? JSON.stringify(contentOf(secondBody).slice(0, 40)) : JSON.stringify(errorOf(secondBody))}`,
    fixFor(errorOf(secondBody).code),
  );
  await fetch(`${base}/debug/conversations/${provider}/${conversation['x-conversation-id']}`, {
    method: 'DELETE',
    headers,
  });
} catch (error) {
  if (!(error instanceof Error && error.message === 'stop')) {
    report(false, 'gateway reachable', String(error), `is the gateway running at ${base}?`);
  }
}

if (failed.length) await printDiagnostic();
if (child) child.kill('SIGTERM');
console.log(
  failed.length ? `\n${failed.length} step(s) failed for ${provider}` : `\nAll smoke steps passed for ${provider}`,
);
process.exit(failed.length ? 1 : 0);
