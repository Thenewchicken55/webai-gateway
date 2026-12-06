import { randomUUID, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { z } from 'zod';
import { config, providerConfig, refreshConfig, type AuthState } from '../config.js';
import { BadRequest, GatewayError, SiteDisabled, UnsupportedFeature } from '../errors.js';
import { logEvent, newRequestId } from '../log.js';
import { conversationStats, resetConversation, sanitizeConversationId, sweepConversations } from '../conversations.js';
import { emulationInstruction, normalizeTools, parseToolReply } from '../tools.js';
import { estimateTokens, type ChatMessage } from '../prompt.js';
import { providerIds, providers, resolveProvider, type ProviderConfig, type ProviderId } from '../providers.js';
import { ProviderRunner, type CompleteFn } from '../runner.js';
import { captureProvider, checkProvider, selectorReport } from '../browser/web-ai.js';
import { isBrowserOpen, releaseBrowser, releaseProvider, sanitizeProfile } from '../browser/browser.js';
import type { CompletionChunk, OpenAIError } from './types.js';

const contentPartSchema = z.object({ type: z.string().optional(), text: z.string().optional() }).passthrough();
const requestSchema = z
  .object({
    model: z.string().trim().min(1).default('copilot'),
    conversation_id: z.string().trim().max(120).optional(),
    messages: z
      .array(
        z.object({
          role: z.enum(['system', 'user', 'assistant', 'tool', 'developer', 'function']),
          content: z.union([z.string().min(1), z.array(contentPartSchema).min(1)]),
        }),
      )
      .min(1)
      .max(config.maxMessages),
    stream: z.boolean().default(false),
    temperature: z.number().finite().min(0).max(2).optional(),
    max_tokens: z.number().int().positive().max(100_000).optional(),
    // Declared so tool requests can be rejected explicitly instead of silently ignored.
    tools: z.array(z.record(z.unknown())).optional(),
    tool_choice: z.unknown().optional(),
    functions: z.array(z.record(z.unknown())).optional(),
    function_call: z.unknown().optional(),
  })
  .superRefine((value, ctx) =>
    value.messages.forEach((message, index) => {
      const content = normalizeContent(message.content);
      if (!content.trim())
        ctx.addIssue({
          code: 'custom',
          path: ['messages', index, 'content'],
          message: 'message content cannot be empty',
        });
      if (content.length > config.maxMessageChars)
        ctx.addIssue({
          code: 'custom',
          path: ['messages', index, 'content'],
          message: `message exceeds ${config.maxMessageChars} characters`,
        });
    }),
  );

type ParsedRequest = z.infer<typeof requestSchema>;
type ParsedMessage = ParsedRequest['messages'][number];

function normalizeContent(content: string | { type?: string; text?: string; [key: string]: unknown }[]): string {
  if (typeof content === 'string') return content;
  return content
    .map((part) => {
      if (typeof part.text === 'string') return part.text;
      const type = part.type ?? 'content';
      if (type === 'image_url' || type === 'input_image' || type === 'image') return '[image omitted: not supported]';
      return type === 'text' || type === 'input_text' ? '' : `[${type}]`;
    })
    .filter(Boolean)
    .join('\n');
}

const normalizeMessages = (messages: ParsedMessage[]): ChatMessage[] =>
  messages.map(({ role, content }) => ({ role, content: normalizeContent(content) }));

const jsonResponse = (payload: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } });

const retryHeaders = (error: unknown): Record<string, string> =>
  error instanceof GatewayError && error.status === 429 ? { 'retry-after': '5' } : {};

function errorResponse(error: unknown, aborted = false) {
  if (aborted) {
    return jsonResponse(
      {
        error: {
          message: 'The provider request timed out or was cancelled',
          type: 'timeout_error',
          code: 'provider_timeout',
        },
      },
      504,
    );
  }
  if (error instanceof GatewayError) {
    return jsonResponse(
      {
        error: {
          message: error.message,
          type: error.type,
          code: error.code,
          ...(error.site ? { site: error.site } : {}),
        } satisfies OpenAIError['error'],
      },
      error.status,
      retryHeaders(error),
    );
  }
  return jsonResponse(
    { error: { message: error instanceof Error ? error.message : 'Request failed', type: 'server_error' } },
    500,
  );
}

/** `?profile=` or `x-profile` selects an account for page-touching debug calls. */
const diagnosticProfile = (c: Context): string | undefined => {
  const raw = c.req.query('profile') ?? c.req.header('x-profile');
  return raw?.trim() ? sanitizeProfile(raw) : undefined;
};

const sameSecret = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

const apiAuth = (request: Request, auth: AuthState) => {
  if (auth.mode === 'disabled') return true;
  // Auth was requested but the key is unavailable: refuse everything rather than fail open.
  if (auth.mode === 'misconfigured') return false;
  const authorization = request.headers.get('authorization') ?? '';
  const bearer = authorization.toLowerCase().startsWith('bearer ') ? authorization.slice(7).trim() : '';
  return sameSecret(bearer, auth.key) || sameSecret(request.headers.get('x-api-key') ?? '', auth.key);
};

const usageOf = (messages: ChatMessage[], answer: string) => {
  const promptTokens = estimateTokens(messages.map((message) => message.content).join('\n'));
  const completionTokens = estimateTokens(answer);
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    note: 'estimated (chars/4); web UIs report no usage',
  };
};

type ChannelEvent = { value: string } | { done: true; error?: unknown };

/** Decouples the queued completion (callbacks) from the SSE stream (pull). */
class DeltaChannel {
  private items: string[] = [];
  private finished = false;
  private failure?: unknown;
  private wake?: () => void;

  push(text: string): void {
    if (!text) return;
    this.items.push(text);
    this.wakeUp();
  }

  end(error?: unknown): void {
    this.finished = true;
    this.failure = error;
    this.wakeUp();
  }

  async take(): Promise<ChannelEvent> {
    while (true) {
      const value = this.items.shift();
      if (value !== undefined) return { value };
      if (this.finished) return { done: true, error: this.failure };
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
  }

  private wakeUp(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
}

type AppEnv = { Variables: { requestId: string } };

export type AppOptions = {
  /** Defaults to the process configuration (`API_KEY` / `API_KEY_FILE`). */
  auth?: AuthState;
  /** Browser work for completions; injectable so route tests need no browser. */
  complete?: CompleteFn;
};

export function createApp(options: AppOptions = {}) {
  const auth = options.auth ?? config.auth;
  const newRunner = (provider: ProviderConfig) =>
    options.complete ? new ProviderRunner(provider, options.complete) : new ProviderRunner(provider);
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    refreshConfig();
    sweepConversations();
    const requestId = (c.req.header('x-request-id') ?? '').trim().slice(0, 64) || newRequestId();
    c.set('requestId', requestId);
    const started = Date.now();
    await next();
    if (c.res) {
      c.res.headers.set('x-request-id', requestId);
      logEvent({
        event: 'request',
        id: requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Date.now() - started,
      });
    }
  });

  const runners = new Map<ProviderId, ProviderRunner>();
  for (const provider of Object.values(providers)) {
    if (providerConfig(provider.id).enabled) runners.set(provider.id, newRunner(provider));
  }

  /** Respects hot-reloaded `enabled`, creating the runner on first use. */
  const runnerFor = (provider: ProviderConfig): ProviderRunner | undefined => {
    if (!providerConfig(provider.id).enabled) return undefined;
    let runner = runners.get(provider.id);
    if (!runner) {
      runner = newRunner(provider);
      runners.set(provider.id, runner);
    }
    return runner;
  };

  const requireKey = async (c: Context, next: Next) => {
    if (auth.mode === 'misconfigured') {
      return c.body(
        JSON.stringify({
          error: {
            message: `Authentication is configured but unavailable: ${auth.reason}`,
            type: 'server_error',
            code: 'auth_misconfigured',
          },
        }),
        503,
        { 'content-type': 'application/json' },
      );
    }
    if (!apiAuth(c.req.raw, auth)) {
      return c.body(
        JSON.stringify({
          error: {
            message: 'Incorrect or missing API key (Authorization: Bearer ...)',
            type: 'invalid_request_error',
            code: 'invalid_api_key',
          },
        }),
        401,
        { 'content-type': 'application/json' },
      );
    }
    await next();
  };
  app.use('/v1/*', requireKey);
  app.use('/debug/*', requireKey);

  app.onError((error) => errorResponse(error));

  const runnerForSite = (site: string): ProviderRunner => {
    let provider: ProviderConfig;
    try {
      provider = resolveProvider(site);
    } catch {
      throw new BadRequest(`unknown or disabled site \`${site}\``);
    }
    // Resolve first so a provider disabled by a hot-reloaded config cannot keep
    // serving through a runner cached at startup.
    const runner = runnerFor(provider);
    if (!runner) throw new SiteDisabled(`${provider.label} is disabled in ${config.configFile}`, provider.id);
    return runner;
  };

  app.get('/', (c) =>
    c.json({
      name: 'webai-gateway',
      status: 'ok',
      endpoints: ['/health', '/v1/models', '/v1/chat/completions', '/debug/sites', '/debug/conversations'],
    }),
  );
  app.get('/health', (c) =>
    c.json({
      status: auth.mode === 'misconfigured' ? 'error' : 'ok',
      browser: 'persistent-playwright',
      authentication: auth.mode,
    }),
  );
  app.get('/healthz', (c) => c.json({ ok: true }));
  app.get('/v1/models', (c) =>
    c.json({
      object: 'list',
      data: providerIds
        .filter((id) => providerConfig(id).enabled)
        .map((id) => ({ id, object: 'model', owned_by: 'webai-gateway' })),
    }),
  );

  app.post('/v1/chat/completions', async (c) => {
    const contentLength = Number(c.req.header('content-length') ?? 0);
    if (contentLength > config.maxBodyBytes) {
      return errorResponse(new BadRequest(`Request body exceeds ${config.maxBodyBytes} bytes`));
    }
    // Chunked requests have no content-length, so measure what actually arrived.
    const raw = await c.req.text().catch(() => '');
    if (Buffer.byteLength(raw, 'utf8') > config.maxBodyBytes) {
      return errorResponse(new BadRequest(`Request body exceeds ${config.maxBodyBytes} bytes`));
    }
    let payload: unknown = null;
    try {
      payload = raw ? JSON.parse(raw) : null;
    } catch {
      payload = null;
    }
    const parsed = requestSchema.safeParse(payload);
    if (!parsed.success) return errorResponse(new BadRequest(parsed.error.message));

    const requestedTools = parsed.data.tools?.length ? parsed.data.tools : parsed.data.functions;
    if (requestedTools?.length) {
      if (!config.toolEmulation) {
        return errorResponse(
          new UnsupportedFeature(
            'Function/tool calling is not supported: this gateway drives chat web UIs that have no tool API. Remove `tools`/`functions`, use a text or whole-file edit mode, or set TOOL_EMULATION=true to emulate one non-streaming tool turn.',
          ),
        );
      }
      if (parsed.data.stream) {
        return errorResponse(
          new UnsupportedFeature('Tool emulation supports non-streaming requests only; send "stream": false.'),
        );
      }
    }

    const { model, stream } = parsed.data;
    const conversationId = sanitizeConversationId(
      parsed.data.conversation_id ?? c.req.header('x-conversation-id') ?? undefined,
    );
    const profileHeader = c.req.header('x-profile');
    const profile = profileHeader ? sanitizeProfile(profileHeader) : undefined;
    let provider: ProviderConfig;
    try {
      provider = resolveProvider(model);
    } catch (error) {
      return errorResponse(new BadRequest(error instanceof Error ? error.message : 'Unsupported provider'));
    }
    const runner = runnerFor(provider);
    if (!runner)
      return errorResponse(new SiteDisabled(`${provider.label} is disabled in ${config.configFile}`, provider.id));

    const id = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    const requestId = c.get('requestId');
    const emulatedTools = requestedTools?.length ? normalizeTools(requestedTools) : [];
    if (requestedTools?.length && emulatedTools.length === 0) {
      return errorResponse(new BadRequest('No usable tools: every tool needs function.name'));
    }
    if (emulatedTools.length && conversationId) {
      return errorResponse(
        new UnsupportedFeature(
          'Tool emulation needs a fresh chat per turn; omit x-conversation-id when sending tools.',
        ),
      );
    }
    const messages = normalizeMessages(parsed.data.messages);
    if (emulatedTools.length) messages.unshift({ role: 'system', content: emulationInstruction(emulatedTools) });
    const queuedAt = Date.now();
    let startedAt: number | undefined;
    let firstTokenAt: number | undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Only the provider work is timed; queueing behind other requests is not.
    const startTimer = () => {
      startedAt ??= Date.now();
      timer ??= setTimeout(() => controller.abort(), config.requestTimeoutMs);
    };
    const stopTimer = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };
    const logCompletion = (outcome: 'ok' | 'error', extra: Record<string, unknown> = {}) => {
      logEvent({
        event: 'completion',
        id: requestId,
        site: provider.id,
        model,
        stream,
        conversation: conversationId ?? null,
        profile: profile ?? 'default',
        queue_ms: startedAt ? startedAt - queuedAt : null,
        first_token_ms: startedAt && firstTokenAt ? firstTokenAt - startedAt : null,
        ms: startedAt ? Date.now() - startedAt : null,
        outcome,
        ...extra,
      });
    };
    c.req.raw.signal.addEventListener('abort', () => controller.abort(), { once: true });

    if (!stream) {
      let answer: string;
      try {
        answer = await runner.run(messages, {
          signal: controller.signal,
          onStart: startTimer,
          ...(conversationId ? { conversationId } : {}),
          ...(profile ? { profile } : {}),
        });
      } catch (error) {
        stopTimer();
        logCompletion('error', { code: error instanceof GatewayError ? error.code : 'server_error' });
        return errorResponse(error, controller.signal.aborted);
      }
      stopTimer();
      logCompletion('ok');
      if (emulatedTools.length) {
        const reply = parseToolReply(answer);
        const toolCalls = reply.toolCalls?.map((call) => ({
          id: `call_${randomUUID()}`,
          type: 'function' as const,
          function: call,
        }));
        return c.json({
          id,
          object: 'chat.completion',
          created,
          model,
          choices: [
            {
              index: 0,
              message: toolCalls
                ? { role: 'assistant', content: null, tool_calls: toolCalls }
                : { role: 'assistant', content: reply.content ?? answer },
              finish_reason: toolCalls ? 'tool_calls' : 'stop',
            },
          ],
          usage: usageOf(messages, answer),
        });
      }
      return c.json({
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
        usage: usageOf(messages, answer),
      });
    }

    const channel = new DeltaChannel();
    let job: Promise<string>;
    try {
      job = runner.run(messages, {
        signal: controller.signal,
        onStart: startTimer,
        ...(conversationId ? { conversationId } : {}),
        ...(profile ? { profile } : {}),
        onDelta: (delta) => {
          firstTokenAt ??= Date.now();
          channel.push(delta);
        },
      });
    } catch (error) {
      stopTimer();
      logCompletion('error', { code: error instanceof GatewayError ? error.code : 'server_error' });
      return errorResponse(error);
    }
    job.then(
      () => {
        channel.end();
        stopTimer();
        logCompletion('ok');
      },
      (error) => {
        channel.end(error);
        stopTimer();
        logCompletion('error', { code: error instanceof GatewayError ? error.code : 'server_error' });
      },
    );

    // Wait for the first event so login/challenge/queue failures are real HTTP errors.
    const first = await channel.take();
    if ('done' in first && first.error) return errorResponse(first.error, controller.signal.aborted);

    const encoder = new TextEncoder();
    let clientGone = false;
    const body = new ReadableStream({
      async start(streamController) {
        const send = (chunk: CompletionChunk | '[DONE]' | { error: OpenAIError['error'] }): boolean => {
          if (clientGone) return false;
          try {
            streamController.enqueue(
              encoder.encode(`data: ${chunk === '[DONE]' ? '[DONE]' : JSON.stringify(chunk)}\n\n`),
            );
            return true;
          } catch {
            // The reader went away between the abort signal and this write.
            clientGone = true;
            controller.abort();
            return false;
          }
        };
        if (
          !send({
            id,
            object: 'chat.completion.chunk',
            created,
            model,
            choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
          })
        )
          return;

        let event: ChannelEvent = first;
        while (true) {
          if ('value' in event) {
            if (
              !send({
                id,
                object: 'chat.completion.chunk',
                created,
                model,
                choices: [{ index: 0, delta: { content: event.value }, finish_reason: null }],
              })
            )
              return;
          } else if (event.error) {
            const mapped = event.error instanceof GatewayError ? event.error : undefined;
            send({
              error: {
                message: event.error instanceof Error ? event.error.message : 'Request failed',
                type: mapped?.type ?? 'server_error',
                code: mapped?.code ?? 'server_error',
                ...(mapped?.site ? { site: mapped.site } : {}),
              },
            });
            break;
          } else {
            send({
              id,
              object: 'chat.completion.chunk',
              created,
              model,
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            });
            break;
          }
          event = await channel.take();
        }
        send('[DONE]');
        try {
          streamController.close();
        } catch {
          /* already cancelled */
        }
      },
      cancel() {
        clientGone = true;
        controller.abort();
      },
    });
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' },
    });
  });

  app.get('/debug/conversations', (c) => c.json(conversationStats()));

  app.delete('/debug/conversations/:site/:id', async (c) => {
    let provider: ProviderConfig;
    try {
      provider = resolveProvider(c.req.param('site'));
    } catch {
      throw new BadRequest(`unknown site \`${c.req.param('site')}\``);
    }
    const id = sanitizeConversationId(c.req.param('id'));
    if (!id) throw new BadRequest('conversation id is empty after sanitizing');
    const profileHeader = c.req.header('x-profile');
    const profile = profileHeader ? sanitizeProfile(profileHeader) : 'default';
    // Closing the page mid-turn would break the running completion, so reset waits for the slot too.
    const runner = runnerFor(provider);
    const reset = () => resetConversation(provider.id, id, profile);
    return c.json({ reset: await (runner ? runner.exclusive(reset) : reset()) });
  });

  app.get('/debug/sites', (c) =>
    c.json(
      Object.fromEntries(
        [...runners].map(([id, runner]) => [
          id,
          {
            queue_depth: runner.depth,
            busy: runner.busy,
            browser_open: isBrowserOpen(id),
            last_error: runner.lastError ?? null,
            last_ok: runner.lastOk ?? null,
            min_delay_ms: runner.minDelayMs,
            recent: runner.recent,
          },
        ]),
      ),
    ),
  );

  // Page-touching diagnostics hold the provider's queue slot for their whole run, so a
  // completion submitted meanwhile waits instead of sharing (or losing) the page.
  app.post('/debug/:site/check', async (c) => {
    const runner = runnerForSite(c.req.param('site'));
    const profile = diagnosticProfile(c) ?? 'default';
    return c.json(await runner.exclusive(() => checkProvider(runner.provider, profile)));
  });

  app.get('/debug/:site/selectors', async (c) => {
    const runner = runnerForSite(c.req.param('site'));
    const profile = diagnosticProfile(c) ?? 'default';
    return c.json(await runner.exclusive(() => selectorReport(runner.provider, profile)));
  });

  app.post('/debug/:site/capture', async (c) => {
    const runner = runnerForSite(c.req.param('site'));
    const profile = diagnosticProfile(c) ?? 'default';
    return c.json({ path: await runner.exclusive(() => captureProvider(runner.provider, 'manual', profile)) });
  });

  app.post('/debug/:site/release', async (c) => {
    const runner = runnerForSite(c.req.param('site'));
    const profile = diagnosticProfile(c);
    await runner.exclusive(() =>
      profile ? releaseBrowser(runner.provider.id, profile) : releaseProvider(runner.provider.id),
    );
    return c.json({ released: runner.provider.id, ...(profile ? { profile } : {}) });
  });

  return app;
}
