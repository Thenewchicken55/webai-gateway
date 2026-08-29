export type ProviderId = 'copilot' | 'm365' | 'chatgpt' | 'claude' | 'gemini' | 'deepseek' | 'grok' | 'perplexity' | 'devin' | 'google-ai-studio';

export type ProviderConfig = {
  id: ProviderId;
  label: string;
  url: string;
  composer: string;
  send: string;
  response: string;
};

export const providers: Record<ProviderId, ProviderConfig> = {
  copilot: { id: 'copilot', label: 'Microsoft Copilot', url: 'https://copilot.microsoft.com/', composer: 'textarea, [contenteditable="true"]', send: 'button[data-testid="submit-button"], button[aria-label*="Submit" i]', response: '[data-testid="ai-message"] .group\\/ai-message-item' },
  m365: { id: 'm365', label: 'Microsoft 365 Copilot Chat', url: 'https://m365.cloud.microsoft/chat/', composer: 'div[contenteditable="true"][role="textbox"], div[contenteditable="true"], textarea', send: 'button[aria-label*="Send" i], button[data-testid*="send" i], button:has-text("Send")', response: '[data-testid*="response"], [class*="allow-text-selection"], .prose, main' },
  chatgpt: { id: 'chatgpt', label: 'ChatGPT', url: 'https://chatgpt.com/', composer: '#prompt-textarea, textarea, [contenteditable="true"]', send: 'button[data-testid="send-button"], button[aria-label*="Send" i]', response: '[data-message-author-role="assistant"], main' },
  claude: { id: 'claude', label: 'Claude', url: 'https://claude.ai/new', composer: 'textarea, [contenteditable="true"]', send: 'button[aria-label*="Send" i], button:has-text("Send")', response: '[data-is-streaming], .font-claude-message, main' },
  gemini: { id: 'gemini', label: 'Google Gemini', url: 'https://gemini.google.com/app', composer: 'rich-textarea, textarea, [contenteditable="true"]', send: 'button[aria-label*="Send" i], button[aria-label*="Submit" i]', response: 'message-content, .model-response-text, main' },
  'google-ai-studio': { id: 'google-ai-studio', label: 'Google AI Studio', url: 'https://aistudio.google.com/prompts/new_chat', composer: 'textarea, [contenteditable="true"]', send: 'button[aria-label*="Run" i], button[aria-label*="Send" i]', response: 'ms-chat-turn, main' },
  deepseek: { id: 'deepseek', label: 'DeepSeek', url: 'https://chat.deepseek.com/', composer: 'textarea, [contenteditable="true"]', send: 'button[aria-label*="Send" i], button:has-text("Send")', response: '.ds-markdown, main' },
  grok: { id: 'grok', label: 'Grok', url: 'https://grok.com/', composer: 'textarea, [contenteditable="true"]', send: 'button[aria-label*="Send" i], button:has-text("Send")', response: '[data-testid*="message"], main' },
  perplexity: { id: 'perplexity', label: 'Perplexity', url: 'https://www.perplexity.ai/', composer: 'textarea, [contenteditable="true"]', send: 'button[aria-label*="Submit" i], button[aria-label*="Send" i]', response: '.prose, main' },
  devin: { id: 'devin', label: 'Devin', url: 'https://app.devin.ai/', composer: 'textarea, [contenteditable="true"]', send: 'button[aria-label*="Send" i], button:has-text("Send")', response: '.prose, main' },
};

export function resolveProvider(model: string): ProviderConfig {
  const normalized = model.toLowerCase().replaceAll('_', '-').replaceAll(' ', '-');
  const aliases: Record<string, ProviderId> = {
    copilot: 'copilot', 'microsoft-copilot': 'copilot',
    m365: 'm365', ms365: 'm365', 'microsoft-365': 'm365', 'copilot-enterprise': 'm365', 'copilot-chat': 'm365', 'm365-copilot': 'm365', enterprise: 'm365', openai: 'chatgpt', gpt: 'chatgpt', chatgpt: 'chatgpt',
    anthropic: 'claude', claude: 'claude', google: 'gemini', gemini: 'gemini',
    'ai-studio': 'google-ai-studio', 'google-ai-studio': 'google-ai-studio', deepseek: 'deepseek',
    grok: 'grok', xai: 'grok', perplexity: 'perplexity', pplx: 'perplexity', devin: 'devin',
  };
  const id = aliases[normalized];
  if (!id) throw new Error(`Unsupported provider/model: ${model}`);
  return providers[id];
}
