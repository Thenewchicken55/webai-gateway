import { providerConfig } from './config.js';
import { BadRequest, GatewayError, QueueFull, abortError } from './errors.js';
import { SerialQueue } from './queue.js';
import type { ProviderConfig } from './providers.js';
import type { ChatMessage } from './prompt.js';
import { completeWithProvider, type CompletionOptions } from './browser/web-ai.js';
import { resetConversation } from './conversations.js';
import type { Attachment } from './attachments.js';

export type RunOptions = {
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onStart?: () => void;
  conversationId?: string;
  profile?: string;
  /** Images/files to upload on the site before the prompt is sent. */
  attachments?: Attachment[];
  /** Close the site's conversation page inside this queue slot (failover handoff). */
  resetConversation?: { conversationId: string; profile: string };
};

export type RunRecord = { at: number; ok: boolean; ms: number; code?: string };

export type CompleteFn = (
  provider: ProviderConfig,
  messages: ChatMessage[],
  options: CompletionOptions,
) => Promise<string>;

/**
 * Per-provider FIFO queue (ported from webai-gateway's SiteRunner): requests to
 * one site run one at a time, separated by `minDelayMs`, and a full queue
 * answers 429 queue_full instead of piling up browser work.
 */
export class ProviderRunner {
  private readonly serial = new SerialQueue();
  private pending = 0;
  busy = false;
  lastEnd = 0;
  lastError?: string;
  lastOk?: number;
  private readonly records: RunRecord[] = [];

  /** Last 20 results, newest last (shown by /debug/sites). */
  get recent(): RunRecord[] {
    return [...this.records];
  }

  private record(ok: boolean, startedAt: number, error?: unknown): void {
    this.records.push({
      at: Date.now(),
      ok,
      ms: Date.now() - startedAt,
      ...(ok ? {} : { code: error instanceof GatewayError ? error.code : 'server_error' }),
    });
    if (this.records.length > 20) this.records.shift();
  }

  constructor(
    provider: ProviderConfig,
    private readonly complete: CompleteFn = completeWithProvider,
    private readonly overrides: { minDelayMs?: number; maxQueue?: number } = {},
  ) {
    this.provider = provider;
  }

  /**
   * The definition this queue serves. `reconcileRunners` re-points it when a
   * custom provider with the same id is re-registered, so the queue keeps its
   * history while navigating to the new URL and selectors.
   */
  provider: ProviderConfig;

  get minDelayMs(): number {
    return this.overrides.minDelayMs ?? providerConfig(this.provider.id).minDelayMs;
  }

  get maxQueue(): number {
    return this.overrides.maxQueue ?? providerConfig(this.provider.id).maxQueue;
  }

  /** Running + queued requests. */
  get depth(): number {
    return this.pending;
  }

  run(messages: ChatMessage[], options: RunOptions = {}): Promise<string> {
    if (this.pending >= this.maxQueue) {
      throw new QueueFull(`${this.provider.id}: queue full (${this.maxQueue}); slow down.`, this.provider.id);
    }
    this.pending += 1;
    const task = this.serial.run(async () => {
      await this.waitMinDelay(options.signal);
      this.busy = true;
      // The generation timeout starts here, not while the request is queued.
      options.onStart?.();
      if (options.resetConversation) {
        await resetConversation(
          this.provider.id,
          options.resetConversation.conversationId,
          options.resetConversation.profile,
        );
      }
      const startedAt = Date.now();
      try {
        const answer = await this.complete(this.provider, messages, options);
        this.lastOk = Date.now();
        this.lastError = undefined;
        this.record(true, startedAt);
        return answer;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.record(false, startedAt, error);
        throw error;
      } finally {
        this.busy = false;
        this.lastEnd = Date.now();
      }
    });
    const settle = () => {
      this.pending -= 1;
    };
    task.then(settle, settle);
    return task;
  }

  /**
   * Run a page-touching operation that is not a completion (status check,
   * selector report, capture, release, conversation reset) under the same
   * serialization as completions. It refuses to start while anything is
   * running or queued, and while it runs, completions queue behind it instead
   * of sharing the page. It does not count as a request for `minDelayMs` or
   * `recent`.
   */
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.busy || this.pending > 0) {
      throw new BadRequest(`${this.provider.id}: site is busy; try again when idle`, this.provider.id);
    }
    this.pending += 1;
    this.busy = true;
    const task = this.serial.run(async () => {
      try {
        return await operation();
      } finally {
        this.busy = false;
      }
    });
    const settle = () => {
      this.pending -= 1;
    };
    task.then(settle, settle);
    return task;
  }

  private async waitMinDelay(signal?: AbortSignal): Promise<void> {
    const remaining = this.lastEnd + this.minDelayMs - Date.now();
    if (remaining <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, remaining);
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortError());
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
