import type { Page } from 'playwright';
import { config } from './config.js';
import { newPage, reservePage, unreservePage } from './browser/browser.js';
import type { ProviderId } from './providers.js';

type Session = { page: Page; lastUsed: number };

const sessions = new Map<string, Session>();

export const conversationKey = (providerId: string, conversationId: string, profile = 'default') =>
  `${providerId}::${profile}::${conversationId}`;

/** Conversation ids arrive from clients, so keep only safe characters. */
export function sanitizeConversationId(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, '')
    .slice(0, 120);
  return cleaned || undefined;
}

function evict(key: string): void {
  const session = sessions.get(key);
  if (!session) return;
  sessions.delete(key);
  unreservePage(session.page);
  void session.page.close().catch(() => undefined);
}

/** Close idle/dead conversations, then enforce the LRU cap. */
export function sweepConversations(now = Date.now()): void {
  for (const [key, session] of sessions) {
    if (session.page.isClosed() || now - session.lastUsed > config.conversationTtlMs) evict(key);
  }
  while (sessions.size > config.maxConversations) {
    let oldestKey: string | undefined;
    let oldest = Infinity;
    for (const [key, session] of sessions) {
      if (session.lastUsed < oldest) {
        oldest = session.lastUsed;
        oldestKey = key;
      }
    }
    if (!oldestKey) break;
    evict(oldestKey);
  }
}

/**
 * `fresh` means the page was just opened, so the caller must send the whole
 * flattened history; otherwise only the newest user message is sent and the
 * web UI keeps its own transcript.
 */
export async function conversationPage(
  providerId: ProviderId,
  conversationId: string,
  profile = 'default',
): Promise<{ page: Page; fresh: boolean }> {
  sweepConversations();
  const key = conversationKey(providerId, conversationId, profile);
  const existing = sessions.get(key);
  if (existing && !existing.page.isClosed()) {
    existing.lastUsed = Date.now();
    return { page: existing.page, fresh: false };
  }
  if (existing) evict(key);

  const page = await newPage(providerId, profile);
  reservePage(page);
  page.on('close', () => {
    if (sessions.get(key)?.page !== page) return;
    sessions.delete(key);
    unreservePage(page);
  });
  sessions.set(key, { page, lastUsed: Date.now() });
  return { page, fresh: true };
}

export async function resetConversation(
  providerId: ProviderId,
  conversationId: string,
  profile = 'default',
): Promise<boolean> {
  const key = conversationKey(providerId, conversationId, profile);
  if (!sessions.has(key)) return false;
  evict(key);
  return true;
}

export async function closeConversations(): Promise<void> {
  for (const key of [...sessions.keys()]) evict(key);
}

export const conversationStats = () => ({
  active: sessions.size,
  max: config.maxConversations,
  ttl_ms: config.conversationTtlMs,
  keys: [...sessions.keys()],
});
