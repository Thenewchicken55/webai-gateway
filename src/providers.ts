/**
 * Provider ids are plain strings: the built-ins below plus any provider the
 * user defines under `providers` in gateway.config.json, so a new free AI UI
 * can be added without touching the code.
 */
export type ProviderId = string;

export type ProviderSelectorGroup =
  | 'input'
  | 'send'
  | 'stop'
  | 'assistant'
  | 'loggedOut'
  | 'loggedIn'
  | 'humanChallenge'
  | 'errorBanner'
  | 'modelOpen'
  | 'model'
  | 'fileInput';

/**
 * Every group is a list of CSS alternatives (any match counts), which is what
 * `debug`/`doctor` report on and what `gateway.config.json` can override.
 */
export type ProviderSelectors = Record<ProviderSelectorGroup, string[]>;

/** Runtime list of the groups above, used to validate config-file providers. */
export const SELECTOR_GROUPS: ProviderSelectorGroup[] = [
  'input',
  'send',
  'stop',
  'assistant',
  'loggedOut',
  'loggedIn',
  'humanChallenge',
  'errorBanner',
  'modelOpen',
  'model',
  'fileInput',
];

export const GENERIC_CHALLENGE_SELECTORS = [
  'iframe[src*="challenges.cloudflare.com"]',
  'iframe[src*="recaptcha"]',
  'iframe[src*="hcaptcha"]',
  'input[name="cf-turnstile-response"]',
  '#challenge-form',
  '#cf-challenge-running',
  '.g-recaptcha',
  '.h-captcha',
];

export type ProviderConfig = {
  id: ProviderId;
  /** Defined in gateway.config.json rather than shipped with the gateway. */
  custom?: boolean;
  label: string;
  url: string;
  /** Fresh-chat URL when it differs from the home URL. */
  newChatUrl?: string;
  /** Hosts (and their subdomains) the chat UI is expected to stay on. */
  hostSuffixes: string[];
  /** URL patterns that identify a login redirect. */
  loginUrlPatterns: string[];
  selectors: ProviderSelectors;
  /** Reply must finish before anything is streamed (see ProviderSettings.streamFinal). */
  streamFinal?: boolean;
};

type ProviderInput = Omit<ProviderConfig, 'selectors'> & { selectors: Partial<ProviderSelectors> };

const define = ({ selectors, ...provider }: ProviderInput): ProviderConfig => ({
  ...provider,
  selectors: {
    input: [],
    send: [],
    stop: [],
    assistant: [],
    loggedOut: [],
    loggedIn: [],
    humanChallenge: GENERIC_CHALLENGE_SELECTORS,
    errorBanner: ['[role="alert"]'],
    modelOpen: [],
    model: [],
    fileInput: ['input[type="file"]'],
    ...selectors,
  },
});

const builtins: Record<string, ProviderConfig> = {
  copilot: define({
    id: 'copilot',
    label: 'Microsoft Copilot',
    // Microsoft redirects copilot.microsoft.com to copilot.com (301), and the
    // session cookie lives on the new host. Both login and chat must use it.
    url: 'https://copilot.com/',
    hostSuffixes: ['copilot.com', 'copilot.microsoft.com'],
    loginUrlPatterns: ['login\\.microsoftonline\\.com', 'login\\.live\\.com', '/login', '/oauth', '/signin', '/auth'],
    selectors: {
      input: ['textarea', '[contenteditable="true"]'],
      send: ['button[data-testid="submit-button"]', 'button[aria-label*="Submit" i]'],
      stop: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop" i]'],
      assistant: ['[data-testid="ai-message"] .group\\/ai-message-item', '[data-testid="ai-message"]'],
      loggedOut: [
        'a[href*="/login"]',
        'a[href*="login.microsoftonline.com"]',
        'a[href*="login.live.com"]',
        'button[data-testid="sign-in"]',
        'button[data-testid="signin"]',
        'a[data-testid="sign-in"]',
        'a[aria-label*="Sign in" i]',
      ],
      loggedIn: ['button[data-testid="user-avatar"]', 'button[aria-label*="Account" i]', 'img[alt*="profile" i]'],
      errorBanner: ['[data-testid="error-message"]', '[role="alert"]'],
    },
  }),
  m365: define({
    id: 'm365',
    label: 'Microsoft 365 Copilot Chat',
    url: 'https://m365.cloud.microsoft/chat/',
    hostSuffixes: ['m365.cloud.microsoft', 'cloud.microsoft', 'microsoft365.com'],
    loginUrlPatterns: ['login\\.microsoftonline\\.com', 'login\\.live\\.com', '/login', '/signin', '/auth'],
    selectors: {
      input: ['div[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]', 'textarea'],
      send: ['button[aria-label*="Send" i]', 'button[data-testid*="send" i]'],
      stop: ['button[aria-label*="Stop" i]', 'button[data-testid*="stop" i]'],
      assistant: ['[data-testid*="response"]', '[class*="allow-text-selection"]', '.prose'],
      loggedOut: ['a[href*="login.microsoftonline.com"]', 'a[href*="login.live.com"]', 'button[data-testid*="signin"]'],
      loggedIn: ['button[aria-label*="Account" i]', '[data-testid*="avatar"]'],
      errorBanner: ['[role="alert"]'],
    },
  }),
  chatgpt: define({
    id: 'chatgpt',
    label: 'ChatGPT',
    url: 'https://chatgpt.com/',
    hostSuffixes: ['chatgpt.com'],
    loginUrlPatterns: ['auth\\.openai\\.com', '/auth/'],
    selectors: {
      input: ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', 'textarea[name="prompt"]', 'textarea'],
      send: ['button[data-testid="send-button"]', 'button[aria-label*="Send" i]'],
      stop: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop" i]'],
      assistant: ['div[data-message-author-role="assistant"]', 'main'],
      loggedOut: ['[data-testid="login-button"]', 'a[href*="/auth/login"]', 'button[data-testid="signup-button"]'],
      loggedIn: ['[data-testid="profile-button"]', '[data-testid="accounts-profile-button"]'],
      errorBanner: ['[data-testid="error-banner"]', '[role="alert"]'],
    },
  }),
  claude: define({
    id: 'claude',
    label: 'Claude',
    url: 'https://claude.ai/',
    newChatUrl: 'https://claude.ai/new',
    hostSuffixes: ['claude.ai'],
    loginUrlPatterns: ['claude\\.ai/login', '/login', '/logout'],
    selectors: {
      input: [
        'div.ProseMirror[contenteditable="true"]',
        'div[contenteditable="true"][aria-label*="prompt"]',
        'textarea',
      ],
      send: ['button[aria-label="Send message"]', 'button[aria-label="Send Message"]', 'button[aria-label*="Send" i]'],
      stop: ['button[aria-label="Stop response"]', 'button[aria-label*="Stop" i]'],
      assistant: ['div.font-claude-response', 'div.font-claude-message', '[data-is-streaming]'],
      loggedOut: ['button[data-testid="login-with-google"]', 'input[type="email"]', 'a[href*="/login"]'],
      loggedIn: ['[data-testid="user-menu-button"]', 'button[data-testid="chat-menu-trigger"]'],
      errorBanner: ['[data-testid="error-banner"]', '[role="alert"]'],
    },
  }),
  gemini: define({
    id: 'gemini',
    label: 'Google Gemini',
    url: 'https://gemini.google.com/app',
    hostSuffixes: ['gemini.google.com'],
    loginUrlPatterns: ['accounts\\.google\\.com', '/ServiceLogin', '/signin'],
    selectors: {
      input: [
        'rich-textarea div.ql-editor[contenteditable="true"]',
        'div.ql-editor[contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
        'textarea',
      ],
      send: ['button.send-button', 'button[aria-label*="Send message"]', 'button[aria-label*="Send" i]'],
      stop: ['button[aria-label*="Stop"]', 'button.stop'],
      assistant: ['model-response message-content', 'message-content.model-response-text', '.model-response-text'],
      loggedOut: [
        'a[href*="accounts.google.com/ServiceLogin"]',
        'a[aria-label^="Sign in"]',
        'gem-button.mavatar-sign-in-button',
      ],
      loggedIn: ['a[href*="accounts.google.com/SignOutOptions"]', 'a[aria-label^="Google Account"]'],
      errorBanner: ['[role="alert"]'],
    },
  }),
  'google-ai-studio': define({
    id: 'google-ai-studio',
    label: 'Google AI Studio',
    url: 'https://aistudio.google.com/prompts/new_chat',
    hostSuffixes: ['aistudio.google.com', 'makersuite.google.com'],
    loginUrlPatterns: ['accounts\\.google\\.com', '/ServiceLogin', '/signin'],
    selectors: {
      input: ['textarea', 'div[contenteditable="true"]'],
      send: ['button[aria-label*="Run" i]', 'button[aria-label*="Send" i]'],
      stop: ['button[aria-label*="Stop" i]'],
      assistant: ['ms-chat-turn', 'main'],
      loggedOut: ['a[href*="accounts.google.com"]', 'a[aria-label^="Sign in"]'],
      loggedIn: ['a[aria-label^="Google Account"]'],
      errorBanner: ['[role="alert"]'],
    },
  }),
  deepseek: define({
    id: 'deepseek',
    label: 'DeepSeek',
    url: 'https://chat.deepseek.com/',
    hostSuffixes: ['deepseek.com'],
    loginUrlPatterns: ['/sign_in', '/sign_up', '/login'],
    selectors: {
      input: ['textarea#chat-input', 'textarea[placeholder*="Message"]', 'textarea', 'div[contenteditable="true"]'],
      send: ['button[aria-label*="Send" i]'],
      stop: [],
      assistant: ['div.ds-markdown', 'div[class*="markdown"]'],
      loggedOut: ['input[type="password"]', 'a[href*="/sign_in"]'],
      loggedIn: [],
      errorBanner: ['[role="alert"]'],
    },
  }),
  grok: define({
    id: 'grok',
    label: 'Grok',
    url: 'https://grok.com/',
    hostSuffixes: ['grok.com'],
    loginUrlPatterns: ['/sign-in', '/sign-up', 'accounts\\.x\\.ai', 'x\\.com/i/flow/login'],
    selectors: {
      input: [
        'textarea[aria-label*="Ask"]',
        'div.tiptap.ProseMirror[contenteditable="true"]',
        'main textarea',
        'textarea',
        'div[contenteditable="true"]',
      ],
      send: ['button[type="submit"][aria-label*="Submit"]', 'button[type="submit"]', 'button[aria-label*="Send" i]'],
      stop: ['button[aria-label*="Stop" i]', 'button[aria-label="Stop model response"]'],
      assistant: [
        'div.message-bubble div.response-content-markdown',
        'div.response-content-markdown',
        'div.message-bubble',
        'main',
      ],
      loggedOut: ['a[href*="/sign-in"]', 'a[href*="/sign-up"]'],
      loggedIn: ['button[aria-label*="Account" i]', '[data-testid="user-menu"]'],
      errorBanner: ['[role="alert"]'],
    },
  }),
  perplexity: define({
    id: 'perplexity',
    label: 'Perplexity',
    url: 'https://www.perplexity.ai/',
    hostSuffixes: ['perplexity.ai'],
    loginUrlPatterns: ['/login', '/signin'],
    selectors: {
      input: ['textarea', 'div[contenteditable="true"]'],
      send: ['button[aria-label*="Submit" i]', 'button[aria-label*="Send" i]'],
      stop: ['button[aria-label*="Stop" i]'],
      assistant: ['.prose', 'main'],
      loggedOut: ['a[href*="/login"]', 'button[data-testid*="login"]'],
      loggedIn: ['button[aria-label*="Account" i]'],
      errorBanner: ['[role="alert"]'],
    },
  }),
  devin: define({
    id: 'devin',
    label: 'Devin',
    url: 'https://app.devin.ai/',
    hostSuffixes: ['devin.ai'],
    loginUrlPatterns: ['/login', '/signin'],
    selectors: {
      input: ['textarea', 'div[contenteditable="true"]'],
      send: ['button[aria-label*="Send" i]'],
      stop: ['button[aria-label*="Stop" i]'],
      assistant: ['.prose', 'main'],
      loggedOut: ['a[href*="/login"]', 'input[type="password"]'],
      loggedIn: ['button[aria-label*="Account" i]'],
      errorBanner: ['[role="alert"]'],
    },
  }),

  qwen: define({
    id: 'qwen',
    label: 'Qwen Chat',
    url: 'https://chat.qwen.ai/',
    hostSuffixes: ['chat.qwen.ai', 'qwen.ai'],
    loginUrlPatterns: ['/auth', 'login\\.qwen', 'accounts\\.qwen'],
    selectors: {
      input: ['textarea.message-input-textarea', 'textarea[placeholder*="Ask Qwen"]', 'textarea'],
      send: ['#send-message-button', 'button[aria-label*="Send" i]', 'button[type="submit"]'],
      stop: ['button[aria-label*="Stop" i]', '#stop-message-button'],
      assistant: ['.markdown-content-container', 'div.chat-assistant', '[class*="markdown-content"]'],
      // Qwen answers anonymously, so a visible composer is proof enough.
      loggedOut: ['input[type="password"]'],
      loggedIn: [],
      errorBanner: ['[role="alert"]', '.ant-message-error'],
      modelOpen: ['button[class*="model-select"]', '#model-selector'],
      model: ['[role="option"]', 'div[class*="model-item"]'],
    },
  }),
  zai: define({
    id: 'zai',
    label: 'Z.ai (GLM)',
    url: 'https://chat.z.ai/',
    hostSuffixes: ['chat.z.ai', 'z.ai'],
    loginUrlPatterns: ['/auth', '/login', '/sign-in'],
    selectors: {
      input: ['textarea#chat-input', 'textarea[placeholder*="Send a Message"]', 'textarea'],
      send: ['button[aria-label="Send Message"]', 'button[aria-label*="Send" i]', 'button#send-message-button'],
      stop: ['button[aria-label*="Stop" i]', 'button:has-text("Stop")'],
      assistant: ['div.chat-assistant', '.markdown-prose', '[class*="markdown"]'],
      loggedOut: ['input[type="password"]'],
      loggedIn: [],
      errorBanner: ['[role="alert"]'],
    },
  }),
  kimi: define({
    id: 'kimi',
    label: 'Kimi',
    url: 'https://www.kimi.com/',
    hostSuffixes: ['kimi.com', 'kimi.ai', 'moonshot.cn'],
    loginUrlPatterns: ['/login', '/signin', '/auth'],
    selectors: {
      input: ['div.chat-input-editor[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
      send: ['button[class*="send"]', 'div[class*="send-button"]', 'button[aria-label*="Send" i]'],
      stop: ['button[aria-label*="Stop" i]', 'div[class*="stop"]'],
      assistant: ['.markdown-container', '[class*="assistant-content"]', '[class*="markdown"]'],
      loggedOut: ['input[type="password"]'],
      loggedIn: [],
      errorBanner: ['[role="alert"]'],
    },
  }),
  brave: define({
    id: 'brave',
    label: 'Brave Ask (Leo)',
    url: 'https://search.brave.com/ask',
    hostSuffixes: ['search.brave.com', 'brave.com'],
    loginUrlPatterns: ['accounts\\.brave', '/login'],
    selectors: {
      input: ['textarea#tap-input-field', 'textarea[placeholder*="Ask anything"]', 'textarea'],
      send: ['button[aria-label="Ask"]', 'button:has-text("Ask")'],
      stop: ['button[aria-label*="Stop" i]'],
      assistant: ['.snippet[data-type="ai"], .tap-response', '[class*="markdown"]'],
      loggedOut: ['input[type="password"]'],
      loggedIn: [],
      errorBanner: ['[role="alert"]'],
    },
  }),
  duckduckgo: define({
    id: 'duckduckgo',
    label: 'Duck.ai',
    url: 'https://duck.ai/',
    hostSuffixes: ['duck.ai', 'duckduckgo.com'],
    loginUrlPatterns: ['/login', '/signin'],
    selectors: {
      input: ['textarea[placeholder*="Ask anything"]', 'textarea'],
      send: ['button[aria-label="Ask"]', 'button:has-text("Ask")'],
      stop: ['button[aria-label*="Stop generating" i]', 'button[aria-label*="Stop" i]'],
      assistant: ['[data-testid="llm-response"]', '[class*="markdown"]', '[data-testid="ai-chat-section"]'],
      loggedOut: ['input[type="password"]'],
      loggedIn: [],
      errorBanner: ['[role="alert"]'],
    },
  }),
  lumo: define({
    id: 'lumo',
    label: 'Proton Lumo',
    url: 'https://lumo.proton.me/',
    // Lumo re-renders the markdown as it grows, so a delta stream would be
    // rewritten mid-flight; send the finished reply as one chunk instead.
    streamFinal: true,
    hostSuffixes: ['lumo.proton.me', 'proton.me'],
    loginUrlPatterns: ['account\\.proton', '/login', '/signup'],
    selectors: {
      input: ['textarea.composer', 'textarea[placeholder*="Ask anything"]', 'textarea'],
      send: ['button[aria-label*="Send" i]', 'button[data-testid*="send" i]'],
      stop: [],
      // `.lumo-markdown` also wraps the user's own bubble, which would count as
      // a reply and echo the prompt back.
      assistant: ['div.assistant-msg-container div.progressive-markdown-content', 'div.progressive-markdown-content'],
      loggedOut: ['input[type="password"]'],
      loggedIn: [],
      errorBanner: ['[role="alert"]'],
    },
  }),
  'google-ai-mode': define({
    id: 'google-ai-mode',
    label: 'Google AI Mode',
    url: 'https://www.google.com/search?udm=50&aep=11',
    hostSuffixes: ['google.com', 'googleusercontent.com'],
    loginUrlPatterns: ['accounts\\.google\\.com', '/ServiceLogin'],
    selectors: {
      input: ['textarea.ITIRGe', 'textarea[placeholder*="Ask anything"]', 'textarea'],
      send: ['button[aria-label*="Send" i]', 'button[type="submit"]'],
      stop: ['button[aria-label*="Stop" i]', 'button:has-text("Stop")'],
      assistant: ['div.sUKAcb', '[data-attrid]', 'main'],
      loggedOut: ['input[type="password"]'],
      loggedIn: [],
      errorBanner: ['[role="alert"]'],
    },
  }),
};

/**
 * Built-ins plus anything registered from `gateway.config.json`. Built-ins keep
 * their shipped definitions; a custom provider may not shadow one.
 */
export const providers: Record<string, ProviderConfig> = { ...builtins };

export const builtinProviderIds = Object.keys(builtins);

/** Provider ids in registry order (built-ins first, then custom ones). */
export const providerIds = (): string[] => Object.keys(providers);

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

const stringList = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry.trim())
    ? value.map((entry) => (entry as string).trim())
    : undefined;

const defaultLoginPatterns = ['/login', '/signin', '/sign-in', '/auth', '/sign_up'];

/**
 * Validates one `providers` entry from gateway.config.json. Unknown fields are
 * ignored; a missing `input` or `assistant` group is an error, because a
 * provider without them could never answer.
 */
export function buildCustomProvider(id: string, input: unknown): { provider?: ProviderConfig; error?: string } {
  const key = id.trim().toLowerCase();
  if (!ID_RE.test(key)) return { error: 'not a valid provider id (use a-z, 0-9 and dashes)' };
  if (builtins[key])
    return { error: `"${key}" is a built-in provider; override it under sites.${key}.selectors instead` };
  if (aliases[key]) return { error: `"${key}" is a reserved alias of ${aliases[key]}` };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'expected an object' };

  const raw = input as Record<string, unknown>;
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!/^https:\/\//.test(url)) return { error: 'url must be an absolute https URL' };
  if (!raw.selectors || typeof raw.selectors !== 'object' || Array.isArray(raw.selectors))
    return { error: 'selectors must be an object of selector groups' };

  const groups = raw.selectors as Record<string, unknown>;
  const selectors: Partial<ProviderSelectors> = {};
  for (const [group, value] of Object.entries(groups)) {
    if (!SELECTOR_GROUPS.includes(group as ProviderSelectorGroup)) {
      return { error: `unknown selector group "${group}" (${SELECTOR_GROUPS.join(', ')})` };
    }
    const list = stringList(value);
    if (!list) return { error: `selectors.${group} must be a non-empty array of strings` };
    selectors[group as ProviderSelectorGroup] = list;
  }
  for (const required of ['input', 'assistant'] as const) {
    if (!selectors[required]?.length) return { error: `selectors.${required} is required` };
  }

  const hostSuffixes = stringList(raw.hostSuffixes) ?? [];
  if (!hostSuffixes.length) {
    try {
      const domain = new URL(url).hostname.replace(/^www\./, '');
      if (domain) hostSuffixes.push(domain);
    } catch {
      /* validated above */
    }
  }

  const newChatUrl = typeof raw.newChatUrl === 'string' && raw.newChatUrl.trim() ? raw.newChatUrl.trim() : undefined;
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : key;
  return {
    provider: define({
      id: key,
      custom: true,
      label,
      url,
      ...(newChatUrl ? { newChatUrl } : {}),
      hostSuffixes,
      loginUrlPatterns: stringList(raw.loginUrlPatterns) ?? defaultLoginPatterns,
      selectors,
    }),
  };
}

/** Replace every custom provider with the ones from the current config file. */
export function registerCustomProviders(list: ProviderConfig[]): void {
  for (const id of Object.keys(providers)) if (!builtins[id]) delete providers[id];
  for (const provider of list) providers[provider.id] = provider;
}

const aliases: Record<string, string> = {
  copilot: 'copilot',
  'microsoft-copilot': 'copilot',
  bing: 'copilot',
  m365: 'm365',
  ms365: 'm365',
  'microsoft-365': 'm365',
  'copilot-enterprise': 'm365',
  'copilot-chat': 'm365',
  'm365-copilot': 'm365',
  enterprise: 'm365',
  openai: 'chatgpt',
  gpt: 'chatgpt',
  chatgpt: 'chatgpt',
  anthropic: 'claude',
  claude: 'claude',
  google: 'gemini',
  gemini: 'gemini',
  'ai-studio': 'google-ai-studio',
  'google-ai-studio': 'google-ai-studio',
  'ai-mode': 'google-ai-mode',
  deepseek: 'deepseek',
  grok: 'grok',
  xai: 'grok',
  perplexity: 'perplexity',
  pplx: 'perplexity',
  devin: 'devin',
  qwen: 'qwen',
  tongyi: 'qwen',
  'qwen-chat': 'qwen',
  zai: 'zai',
  'z-ai': 'zai',
  glm: 'zai',
  chatglm: 'zai',
  zhipu: 'zai',
  kimi: 'kimi',
  moonshot: 'kimi',
  brave: 'brave',
  leo: 'brave',
  'brave-ask': 'brave',
  duckduckgo: 'duckduckgo',
  duck: 'duckduckgo',
  'duck-ai': 'duckduckgo',
  'duck.ai': 'duckduckgo',
  ddg: 'duckduckgo',
  lumo: 'lumo',
  proton: 'lumo',
  'proton-lumo': 'lumo',
};

export function resolveProvider(model: string): ProviderConfig {
  const normalized = model
    .trim()
    .toLowerCase()
    .replace(/^webai\//, '')
    .replaceAll('_', '-')
    .replaceAll(' ', '-');
  const id = aliases[normalized] ?? normalized;
  const provider = providers[id];
  if (!provider) throw new Error(`Unsupported provider/model: ${model}`);
  return provider;
}
