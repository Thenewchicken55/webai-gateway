import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildCustomProvider,
  providerIds,
  providers,
  registerCustomProviders,
  type ProviderConfig,
  type ProviderId,
  type ProviderSelectors,
} from './providers.js';
import { AUTO_MODEL_IDS } from './router.js';

const bool = (value: string | undefined, fallback: boolean) =>
  value === undefined ? fallback : ['true', '1', 'yes'].includes(value.toLowerCase());

const positiveInt = (value: string | undefined, fallback: number) => {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

export type ProviderSettings = {
  enabled: boolean;
  headless: boolean;
  /** Minimum gap between the end of one request and the start of the next. */
  minDelayMs: number;
  /** Queued + running requests allowed before 429 queue_full. */
  maxQueue: number;
  readyTimeoutMs: number;
  /** How long an attachment upload may take before the prompt is sent anyway. */
  uploadTimeoutMs: number;
  firstTokenTimeoutMs: number;
  maxResponseMs: number;
  /** Text unchanged for this long (and no stop button) means the reply is done. */
  settleMs: number;
  pollMs: number;
  /** Recycle the browser after this many requests (0 disables). */
  maxRequestsPerBrowser: number;
  /** Visible text of the model option to pick before each new chat. */
  model?: string;
  /**
   * Sites that re-render a reply while it streams (closing markdown, collapsing
   * "thinking" panels) cannot be streamed incrementally without the client
   * seeing text that later changes. Such a site sends the whole answer as one
   * delta once the turn is done.
   */
  streamFinal: boolean;
  selectors: ProviderSelectors;
};

export type ProviderOverride = Partial<Omit<ProviderSettings, 'selectors'>> & {
  selectors?: Partial<ProviderSelectors>;
};

const configFile = path.resolve(process.env.CONFIG_FILE ?? './gateway.config.json');

type ConfigFile = {
  sites?: Record<string, ProviderOverride>;
  providers?: Record<string, unknown>;
  router?: Record<string, unknown>;
};

const readConfigFile = (file: string): ConfigFile => {
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as ConfigFile;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    console.warn(`Ignoring unreadable ${file}: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  }
};

const initial = readConfigFile(configFile);
const overrides: Record<string, ProviderOverride> = initial.sites ?? {};

/** Every `providers` entry in the config file, validated; bad ones are logged and skipped. */
function readCustomProviders(parsed: ConfigFile): ProviderConfig[] {
  const list: ProviderConfig[] = [];
  for (const [id, entry] of Object.entries(parsed.providers ?? {})) {
    const built = buildCustomProvider(id, entry);
    if (built.provider) list.push(built.provider);
    else console.warn(`Ignoring providers.${id} in ${configFile}: ${built.error}`);
  }
  return list;
}

registerCustomProviders(readCustomProviders(initial));

/** Shared routing settings for the `auto` model and cross-provider failover. */
export type RouterSettings = {
  /** Preferred provider order for `auto`; empty means every enabled provider in registry order. */
  order: string[];
  maxAttempts: number;
  /** Skip a provider this long after it reports a usage limit or login wall. */
  cooldownMs: number;
  /** Let a request pinned to one provider continue on another when it fails. */
  fallback: boolean;
  /** Keep a conversation on the provider that served its last turn. */
  sticky: boolean;
};

export const DEFAULT_ROUTER: RouterSettings = {
  order: [],
  maxAttempts: 5,
  cooldownMs: 15 * 60_000,
  fallback: true,
  sticky: true,
};

/** Pure so config-file routing can be unit-tested. */
export function buildRouterSettings(input: unknown = {}): RouterSettings {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const order = Array.isArray(raw.order) ? raw.order.filter((entry): entry is string => typeof entry === 'string') : [];
  const count = Number(raw.maxAttempts);
  const cooldown = Number(raw.cooldownMs);
  const bool = (key: keyof typeof DEFAULT_ROUTER, fallbackValue: boolean) =>
    typeof raw[key] === 'boolean' ? (raw[key] as boolean) : fallbackValue;
  return {
    order: order.map((id) => id.trim().toLowerCase()).filter(Boolean),
    maxAttempts: Number.isInteger(count) && count > 0 ? Math.min(count, 10) : DEFAULT_ROUTER.maxAttempts,
    cooldownMs: Number.isFinite(cooldown) && cooldown >= 0 ? cooldown : DEFAULT_ROUTER.cooldownMs,
    fallback: bool('fallback', DEFAULT_ROUTER.fallback),
    sticky: bool('sticky', DEFAULT_ROUTER.sticky),
  };
}

export const routerSettings: RouterSettings = buildRouterSettings(initial.router);
let overridesMtime = (() => {
  try {
    return statSync(configFile).mtimeMs;
  } catch {
    return 0;
  }
})();

/** Re-read gateway.config.json when it changes, without a restart. */
export function refreshConfig(): void {
  let mtime = 0;
  try {
    mtime = statSync(configFile).mtimeMs;
  } catch {
    mtime = 0;
  }
  if (mtime === overridesMtime) return;
  overridesMtime = mtime;
  const next = readConfigFile(configFile);
  for (const key of Object.keys(overrides)) delete overrides[key];
  Object.assign(overrides, next.sites ?? {});
  registerCustomProviders(readCustomProviders(next));
  Object.assign(routerSettings, buildRouterSettings(next.router));
  settingsCache.clear();
}

/**
 * How the gateway authenticates requests.
 *
 * - `disabled`: neither `API_KEY` nor `API_KEY_FILE` is set (the deliberate localhost default).
 * - `required`: a non-empty key came from `API_KEY` or the file named by `API_KEY_FILE`.
 * - `misconfigured`: `API_KEY_FILE` was set explicitly but is missing, unreadable or empty.
 *   Auth was requested, so the gateway must not silently fall back to "no auth".
 */
export type AuthState =
  | { mode: 'disabled' }
  | { mode: 'required'; key: string }
  | { mode: 'misconfigured'; reason: string };

/** Pure so it can be tested without restarting the process. */
export function resolveAuth(env: Record<string, string | undefined> = process.env): AuthState {
  const direct = env.API_KEY?.trim();
  if (direct) return { mode: 'required', key: direct };
  if (!env.API_KEY_FILE) return { mode: 'disabled' };
  const file = path.resolve(env.API_KEY_FILE);
  let contents: string;
  try {
    contents = readFileSync(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unreadable';
    return {
      mode: 'misconfigured',
      reason: `API_KEY_FILE=${file} could not be read (${code}). Run \`bun run keygen\` to create it, fix the path, or unset API_KEY_FILE to run without auth.`,
    };
  }
  const key = contents.trim();
  if (!key) {
    return {
      mode: 'misconfigured',
      reason: `API_KEY_FILE=${file} is empty. Run \`bun run keygen\` to write a key, or unset API_KEY_FILE to run without auth.`,
    };
  }
  return { mode: 'required', key };
}

const apiKeyFile = path.resolve(process.env.API_KEY_FILE ?? './config/api_key');
const auth = resolveAuth();

export const config = {
  host: process.env.HOST ?? '127.0.0.1',
  port: positiveInt(process.env.PORT, 8787),
  headless: bool(process.env.HEADLESS, false),
  profileDir: path.resolve(process.env.PROFILE_DIR ?? './playwright-profile'),
  executablePath: process.env.BROWSER_EXECUTABLE_PATH,
  /** Auth stays off unless API_KEY (or an explicit API_KEY_FILE) is set; a broken key file fails closed. */
  auth,
  apiKey: auth.mode === 'required' ? auth.key : undefined,
  apiKeyFile,
  configFile,
  requestTimeoutMs: positiveInt(process.env.REQUEST_TIMEOUT_MS, 300_000),
  maxBodyBytes: positiveInt(process.env.MAX_BODY_BYTES, 2_000_000),
  maxMessages: positiveInt(process.env.MAX_MESSAGES, 128),
  maxMessageChars: positiveInt(process.env.MAX_MESSAGE_CHARS, 200_000),
  composerMaxChars: positiveInt(process.env.COMPOSER_MAX_CHARS, 8_000),
  debugDir: path.resolve(process.env.DEBUG_DIR ?? './debug'),
  logLevel: (process.env.LOG_LEVEL ?? 'info').toLowerCase() === 'silent' ? ('silent' as const) : ('info' as const),
  conversationTtlMs: positiveInt(process.env.CONVERSATION_TTL_MS, 1_800_000),
  maxConversations: positiveInt(process.env.MAX_CONVERSATIONS, 8),
  // Base64 inflates by 4/3 and must fit inside MAX_BODY_BYTES (2 MB by default),
  // so the default upload budget leaves room for the prompt text around it.
  maxUploadBytes: positiveInt(process.env.MAX_UPLOAD_BYTES, 1_400_000),
  maxUploadFiles: positiveInt(process.env.MAX_UPLOAD_FILES, 10),
  allowRemoteImages: bool(process.env.ALLOW_REMOTE_IMAGES, false),
  remoteImageAllowlist: (process.env.REMOTE_IMAGE_ALLOWLIST ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean),
  remoteImageTimeoutMs: positiveInt(process.env.REMOTE_IMAGE_TIMEOUT_MS, 10_000),
  toolEmulation: bool(process.env.TOOL_EMULATION, false),
};

function buildSelectors(base: ProviderSelectors, override: Partial<ProviderSelectors> = {}): ProviderSelectors {
  const selectors = { ...base } as Record<string, string[]>;
  for (const [group, value] of Object.entries(override)) {
    if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) selectors[group] = value;
  }
  return selectors as unknown as ProviderSelectors;
}

/** Effective selectors for a provider: its defaults plus config overrides. */
export function providerSelectors(provider: ProviderConfig): ProviderSelectors {
  return buildSelectors(provider.selectors, overrides[provider.id]?.selectors);
}

const settingsCache = new Map<ProviderId, ProviderSettings>();

/** Configured model label, trimmed; anything that is not a non-empty string is ignored. */
const modelOf = (id: string, value: unknown): string | undefined => {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'string' && value.trim()) return value.trim();
  console.warn(`Ignoring sites.${id}.model in ${configFile}: expected the picker option's visible text`);
  return undefined;
};

/** Effective settings for one provider from its config override (pure; exported for tests). */
export function buildProviderSettings(provider: ProviderConfig, override: ProviderOverride = {}): ProviderSettings {
  const model = modelOf(provider.id, override.model);
  return {
    enabled: override.enabled ?? true,
    headless: override.headless ?? config.headless,
    minDelayMs: override.minDelayMs ?? 5_000,
    maxQueue: override.maxQueue ?? 8,
    readyTimeoutMs: override.readyTimeoutMs ?? 20_000,
    uploadTimeoutMs: override.uploadTimeoutMs ?? 60_000,
    firstTokenTimeoutMs: override.firstTokenTimeoutMs ?? 60_000,
    maxResponseMs: override.maxResponseMs ?? config.requestTimeoutMs,
    settleMs: override.settleMs ?? 2_500,
    pollMs: override.pollMs ?? 250,
    maxRequestsPerBrowser: override.maxRequestsPerBrowser ?? positiveInt(process.env.MAX_REQUESTS_PER_BROWSER, 200),
    streamFinal: override.streamFinal ?? provider.streamFinal ?? false,
    ...(model ? { model } : {}),
    selectors: buildSelectors(provider.selectors, override.selectors),
  };
}

export function providerConfig(id: ProviderId): ProviderSettings {
  const cached = settingsCache.get(id);
  if (cached) return cached;
  const provider = providers[id];
  if (!provider) throw new Error(`Unknown provider: ${id}`);
  const settings = buildProviderSettings(provider, overrides[id]);
  settingsCache.set(id, settings);
  return settings;
}

export const enabledProviderIds = (): ProviderId[] => providerIds().filter((id) => providerConfig(id).enabled);

/** Model ids `/v1/models` advertises: every enabled provider plus `auto` when there are two or more. */
export const listedModelIds = (): string[] => {
  const enabled = enabledProviderIds();
  return enabled.length > 1 ? [...enabled, AUTO_MODEL_IDS[0]] : enabled;
};

export function writeApiKeyFile(file = config.apiKeyFile): string {
  const key = `webai-${randomBytes(32).toString('base64url')}`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  return file;
}
