import { providerConfig } from './config.js';
import { QueueFull, abortError } from './errors.js';
import { SerialQueue } from './queue.js';
import type { ProviderConfig } from './providers.js';
import type { ChatMessage } from './prompt.js';
import { completeWithProvider, type CompletionOptions } from './browser/web-ai.js';

export type RunOptions = { signal?: AbortSignal; onDelta?: (delta: string) => void; onStart?: () => void };

type CompleteFn = (provider: ProviderConfig, messages: ChatMessage[], options: CompletionOptions) => Promise<string>;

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

  constructor(
    readonly provider: ProviderConfig,
    private readonly complete: CompleteFn = completeWithProvider,
    private readonly overrides: { minDelayMs?: number; maxQueue?: number } = {},
  ) {}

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
      try {
        const answer = await this.complete(this.provider, messages, options);
        this.lastOk = Date.now();
        this.lastError = undefined;
        return answer;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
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
