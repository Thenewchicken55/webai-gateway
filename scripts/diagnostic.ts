/**
 * The paste-able report `bun run smoke` prints when a step fails. One paste
 * should be enough to debug a live site remotely, so it collects versions,
 * the gateway's startup log, every failed step, what the page looked like and
 * where debug artifacts were saved.
 *
 * It must never leak secrets: env values are reported as set/unset, the API
 * key and anything token-shaped is masked, URLs lose their query and hash,
 * and artifact files (which can hold conversation text) are listed, not read,
 * apart from meta.json's url/title/error fields.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type FailedStep = { step: string; detail: string; fix?: string };

/** Masks the known key, bearer/cookie values, token-shaped strings, URL queries and the home dir. */
export const redact = (text: string, secrets: (string | undefined)[] = []): string => {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  return out
    .replace(
      /(authorization|cookie|set-cookie|x-api-key|api[_-]?key|token|secret|password)(["']?\s*[:=]\s*["']?)(?!(?:set|unset)\b)((?:Bearer|Basic)\s+)?([^\s"',;}]+)/gi,
      '$1$2$3[redacted]',
    )
    .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer [redacted]')
    .replace(/(https?:\/\/[^\s"'?#]+)[?#](?!\[query removed\])[^\s"']*/g, '$1?[query removed]')
    .replace(/\b(?:sk|pk|rk|xox[abp]?|gh[pousr])[-_][A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[redacted]')
    .replace(/\b[A-Za-z0-9_]{32,}\b/g, '[redacted]')
    .split(os.homedir() || '\u0000')
    .join('~');
};

const run = (command: string, args: string[], cwd?: string) => {
  try {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 5_000 });
    return result.status === 0 ? result.stdout.trim() : undefined;
  } catch {
    return undefined;
  }
};

const packageVersion = (root: string, name: string) => {
  try {
    return (
      JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }
    ).version;
  } catch {
    return 'not installed';
  }
};

const osLine = () => {
  if (process.platform === 'darwin') {
    const version = run('sw_vers', ['-productVersion']);
    return `macOS ${version ?? '?'} (${os.arch()}, Darwin ${os.release()})`;
  }
  return `${process.platform} ${os.release()} (${os.arch()})`;
};

export const versionLines = (root: string): string[] => {
  let gatewayVersion = '?';
  try {
    gatewayVersion = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    /* keep ? */
  }
  const commit = run('git', ['rev-parse', '--short', 'HEAD'], root) ?? '?';
  const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root) ?? '?';
  const dirty = run('git', ['status', '--porcelain', '--untracked-files=no'], root);
  return [
    `gateway  ${gatewayVersion} @ ${commit} (${branch}${dirty ? ', local changes' : ''})`,
    `bun      ${process.versions.bun ?? 'not bun'} · ${osLine()}`,
    `deps     hono ${packageVersion(root, 'hono')} · playwright ${packageVersion(root, 'playwright')} · zod ${packageVersion(root, 'zod')}`,
  ];
};

const ENV_FLAGS = [
  'API_KEY',
  'API_KEY_FILE',
  'CONFIG_FILE',
  'HOST',
  'PORT',
  'HEADLESS',
  'BROWSER_EXECUTABLE_PATH',
  'PROFILE_DIR',
  'DEBUG_DIR',
  'REQUEST_TIMEOUT_MS',
  'TOOL_EMULATION',
];

/** Which settings are set, never their values (HEADLESS/PORT/HOST/TOOL_EMULATION are harmless and shown). */
export const envLine = (env: NodeJS.ProcessEnv = process.env, root?: string) => {
  const shown = new Set(['HOST', 'PORT', 'HEADLESS', 'TOOL_EMULATION', 'REQUEST_TIMEOUT_MS']);
  const parts = ENV_FLAGS.map((name) => {
    const value = env[name];
    if (value === undefined || value === '') return `${name}=unset`;
    return shown.has(name) ? `${name}=${value}` : `${name}=set`;
  });
  const configFile = root ? existsSync(path.join(root, 'gateway.config.json')) : false;
  return `env      (this shell) ${parts.join(' ')} · gateway.config.json ${configFile ? 'present' : 'absent'}`;
};

type ProbeEntry = { selector: string; count?: number; visible?: number; error?: string };

/** One line per selector group, plus hints for groups where nothing is visible. */
export const pageStateLines = (report: Record<string, unknown> | undefined): string[] => {
  if (!report) return ['(page state unavailable)'];
  const lines: string[] = [];
  const page = report._page as { url?: string; title?: string } | undefined;
  if (page) lines.push(`page     ${page.url ?? '?'} · title ${JSON.stringify(page.title ?? '')}`);
  const empty: string[] = [];
  for (const [group, entries] of Object.entries(report)) {
    if (group.startsWith('_') || !Array.isArray(entries)) continue;
    const list = entries as ProbeEntry[];
    if (!list.length) continue;
    const visible = list.reduce((sum, entry) => sum + (entry.visible ?? 0), 0);
    if (visible === 0) empty.push(group);
    const detail = list
      .map((entry) =>
        entry.error ? `${entry.selector} ERR` : `${entry.selector} ${entry.visible ?? 0}/${entry.count ?? 0}`,
      )
      .join(' | ');
    lines.push(`${visible > 0 ? 'ok  ' : 'none'} ${group.padEnd(10)} ${detail}`);
  }
  if (empty.length) {
    const hints: Record<string, string> = {
      input: 'no composer visible: signed out, a challenge/consent wall, or the input selector drifted',
      login: 'login markers visible counts are fine; none means the sign-in check cannot tell',
      send: 'no send button: it may appear only after typing, or the selector drifted',
      response: 'no response nodes: normal before a reply; after one it means the response selector drifted',
    };
    for (const group of empty) if (hints[group]) lines.push(`hint     ${group}: ${hints[group]}`);
  }
  return lines;
};

const ARTIFACT_PATH = /\[debug artifacts: ([^\]]+)\]/g;

/** Collects artifact dirs mentioned in error text, plus any extra paths. */
export const artifactPaths = (texts: string[], extra: (string | null | undefined)[] = []): string[] => {
  const found = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(ARTIFACT_PATH)) found.add(match[1].trim());
  for (const dir of extra) if (dir) found.add(dir);
  return [...found];
};

export const artifactLines = (
  dirs: string[],
  secrets: (string | undefined)[] = [],
  includeSelectors = true,
): string[] => {
  if (!dirs.length) return ['(no debug artifacts were written)'];
  const lines: string[] = [];
  for (const dir of dirs) {
    lines.push(redact(dir, secrets));
    try {
      const files = readdirSync(dir).map(
        (name) => `${name} ${Math.round(statSync(path.join(dir, name)).size / 1024)} KB`,
      );
      lines.push(`  files: ${files.join(', ')}`);
      const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8')) as Record<string, unknown>;
      const keep = ['reason', 'url', 'title', 'meta_error', 'screenshot_error', 'dom_error'];
      const summary = keep
        .filter((key) => meta[key] !== undefined)
        .map((key) => `${key}=${JSON.stringify(meta[key]).slice(0, 160)}`)
        .join(' ');
      if (summary) lines.push(`  meta: ${redact(summary, secrets)}`);
      const selectors = meta.selectors as Record<string, unknown> | undefined;
      if (selectors && includeSelectors)
        for (const line of pageStateLines(selectors)) lines.push(`  ${redact(line, secrets)}`);
    } catch {
      lines.push('  (not readable from here)');
    }
  }
  lines.push(
    '  These files can contain your conversation and account page; share a screenshot only if you are comfortable.',
  );
  return lines;
};

export type Diagnostic = {
  root: string;
  provider: string;
  profile?: string;
  base: string;
  startedGateway: boolean;
  health?: unknown;
  failures: FailedStep[];
  gatewayLog: string;
  pageState?: Record<string, unknown>;
  pageStateError?: string;
  artifacts: string[];
  secrets: (string | undefined)[];
};

export const renderDiagnostic = (diagnostic: Diagnostic): string => {
  const clean = (text: string) => redact(text, diagnostic.secrets);
  const log = diagnostic.gatewayLog.trim().split('\n').slice(-60);
  const lines = [
    '',
    '===== webai-gateway smoke diagnostic: paste everything down to "end" =====',
    `when     ${new Date().toISOString()} · provider ${diagnostic.provider}${diagnostic.profile ? ` · profile ${diagnostic.profile}` : ''}`,
    ...versionLines(diagnostic.root),
    envLine(process.env, diagnostic.root),
    `gateway  ${diagnostic.base} · ${diagnostic.startedGateway ? 'started by smoke' : 'already running (its log is in that terminal)'}`,
    `health   ${diagnostic.health === undefined ? 'unreachable' : JSON.stringify(diagnostic.health)}`,
    '',
    '--- failed steps',
    ...diagnostic.failures.flatMap((failure) => [
      `${failure.step}: ${failure.detail}`,
      ...(failure.fix ? [`  fix: ${failure.fix}`] : []),
    ]),
    '',
    '--- page state (GET /debug/<site>/selectors, after the failure; default profile)',
    ...(diagnostic.pageState
      ? pageStateLines(diagnostic.pageState)
      : [`(unavailable: ${diagnostic.pageStateError ?? 'not collected'})`]),
    '',
    '--- debug artifacts',
    ...artifactLines(diagnostic.artifacts, diagnostic.secrets, !diagnostic.pageState),
    '',
    `--- gateway log (last ${log.length} lines)`,
    ...(diagnostic.startedGateway
      ? log.map((line) => (line.length > 700 ? `${line.slice(0, 700)}… (${line.length} chars)` : line))
      : ['(not captured: the gateway was already running)']),
    '===== end of diagnostic =====',
  ];
  return lines.map(clean).join('\n');
};
