import { config } from './config.js';
import type { Attachment } from './attachments.js';

export type ChatMessage = {
  role: string;
  content: string;
  /** Uploads that arrived with this message; fresh chats replay all of them. */
  attachments?: Attachment[];
};

/**
 * Web chat UIs are not built to receive an entire agentic payload (system
 * prompt, tool schemas, tool results) in one paste; large pastes reliably
 * fail or hang against a real, React-controlled composer. Keeping only the
 * most recent content bounds what actually gets typed, regardless of how
 * much the API-level request was allowed to contain.
 *
 * System messages are truncated separately from the tail of the
 * conversation: clients like aider put their critical formatting
 * instructions in the system message (the earliest one), so trimming
 * everything uniformly from the front reliably destroys exactly the
 * instructions needed to parse the reply, while keeping raw file content
 * that's useless without them.
 */
export const flattenMessages = (messages: ChatMessage[], maxChars = config.composerMaxChars): string => {
  const systemText = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n\n');
  const restFlat = messages
    .filter((message) => message.role !== 'system')
    .map((message) => `${message.role.toUpperCase()}:\n${message.content}`)
    .join('\n\n');
  const full = systemText ? `SYSTEM:\n${systemText}\n\n${restFlat}` : restFlat;
  if (full.length <= maxChars) return full;

  const systemBudget = Math.min(systemText.length, Math.floor(maxChars * 0.6));
  const truncatedSystem =
    systemText.length > systemBudget
      ? `${systemText.slice(0, systemBudget)}\n[...system prompt truncated...]`
      : systemText;
  const remainingBudget = Math.max(0, maxChars - truncatedSystem.length - 40);
  const truncatedRest =
    restFlat.length > remainingBudget ? `[earlier context truncated]\n\n${restFlat.slice(-remainingBudget)}` : restFlat;
  return truncatedSystem ? `SYSTEM:\n${truncatedSystem}\n\n${truncatedRest}` : truncatedRest;
};

/** Web UIs report no usage, so this is the same chars/4 estimate webai-gateway used. */
export const estimateTokens = (text: string): number => (text ? Math.max(1, Math.ceil(text.length / 4)) : 0);
