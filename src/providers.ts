export type ProviderId =
  | 'copilot'
  | 'm365'
  | 'chatgpt'
  | 'claude'
  | 'gemini'
  | 'deepseek'
  | 'grok'
  | 'perplexity'
  | 'devin'
  | 'google-ai-studio';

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
  | 'model';

/**
 * Every group is a list of CSS alternatives (any match counts), which is what
 * `debug`/`doctor` report on and what `gateway.config.json` can override.
 */
export type ProviderSelectors = Record<ProviderSelectorGroup, string[]>;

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
  label: string;
  url: string;
  /** Fresh-chat URL when it differs from the home URL. */
  newChatUrl?: string;
  /** Hosts (and their subdomains) the chat UI is expected to stay on. */
  hostSuffixes: string[];
  /** URL patterns that identify a login redirect. */
  loginUrlPatterns: string[];
  selectors: ProviderSelectors;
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
    ...selectors,
  },
});

export const providers: Record<ProviderId, ProviderConfig> = {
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
};

export const providerIds = Object.keys(providers) as ProviderId[];

const aliases: Record<string, ProviderId> = {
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
  deepseek: 'deepseek',
  grok: 'grok',
  xai: 'grok',
  perplexity: 'perplexity',
  pplx: 'perplexity',
  devin: 'devin',
};

export function resolveProvider(model: string): ProviderConfig {
  const normalized = model
    .trim()
    .toLowerCase()
    .replace(/^webai\//, '')
    .replaceAll('_', '-')
    .replaceAll(' ', '-');
  const id = aliases[normalized];
  if (!id) throw new Error(`Unsupported provider/model: ${model}`);
  return providers[id];
}
