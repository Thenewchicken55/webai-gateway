import { completeWithProvider } from './web-ai.js';
import { providers, type ProviderConfig } from '../providers.js';
import type { CompletionOptions } from './web-ai.js';

export async function complete(messages: { role: string; content: string }[]): Promise<string> {
  return completeWithProvider(providers.copilot, messages);
}

export async function completeForProvider(provider: ProviderConfig, messages: { role: string; content: string }[], options?: CompletionOptions): Promise<string> {
  return completeWithProvider(provider, messages, options);
}
