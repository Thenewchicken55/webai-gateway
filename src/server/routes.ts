import { Hono } from 'hono';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { completeForProvider } from '../browser/copilot.js';
import { providers, resolveProvider } from '../providers.js';
import { SerialQueue } from '../queue.js';
import { config } from '../config.js';
import type { CompletionChunk, OpenAIError } from './types.js';

const contentPartSchema = z.object({ type: z.string().optional(), text: z.string().optional() }).passthrough();
const requestSchema = z.object({
  model: z.string().trim().min(1).default('copilot'),
  messages: z.array(z.object({
    role: z.enum(['system', 'user', 'assistant', 'tool', 'developer']),
    content: z.union([z.string().min(1), z.array(contentPartSchema).min(1)]),
  })).min(1).max(config.maxMessages),
  stream: z.boolean().default(false),
  temperature: z.number().finite().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().max(100_000).optional(),
}).superRefine((value, ctx) => value.messages.forEach((message, index) => {
  const content = normalizeContent(message.content);
  if (!content.trim()) ctx.addIssue({ code: 'custom', path: ['messages', index, 'content'], message: 'message content cannot be empty' });
  if (content.length > config.maxMessageChars) ctx.addIssue({ code: 'custom', path: ['messages', index, 'content'], message: `message exceeds ${config.maxMessageChars} characters` });
}));

type ParsedRequest = z.infer<typeof requestSchema>;
type ParsedMessage = ParsedRequest['messages'][number];

function normalizeContent(content: string | { type?: string; text?: string; [key: string]: unknown }[]): string {
  if (typeof content === 'string') return content;
  return content.map((part) => part.text ?? (part.type === 'text' ? '' : `[${part.type ?? 'content'}]`)).join('\n');
}

function normalizeMessages(messages: ParsedMessage[]) {
  return messages.map(({ role, content }) => ({ role, content: normalizeContent(content) }));
}

const errorResponse = (message: string, type: string, status: 400 | 401 | 413 | 500 | 504, code?: string) =>
  new Response(JSON.stringify({ error: { message, type, ...(code ? { code } : {}) } } satisfies OpenAIError), { status, headers: { 'content-type': 'application/json' } });

const apiAuth = (request: Request) => {
  if (!config.apiKey) return true;
  const authorization = request.headers.get('authorization');
  return authorization === `Bearer ${config.apiKey}` || request.headers.get('x-api-key') === config.apiKey;
};

export function createApp() {
  const app = new Hono();
  const queue = new SerialQueue();

  app.use('/v1/*', async (c, next) => {
    if (!apiAuth(c.req.raw)) return c.body(JSON.stringify({ error: { message: 'Invalid or missing API key', type: 'authentication_error' } }), 401, { 'content-type': 'application/json' });
    await next();
  });
  app.get('/', (c) => c.json({ name: 'copilot-gui-api', status: 'ok', endpoints: ['/health', '/v1/models', '/v1/chat/completions'] }));
  app.get('/health', (c) => c.json({ status: 'ok', browser: 'persistent-playwright', authentication: config.apiKey ? 'required' : 'disabled' }));
  app.get('/v1/models', (c) => c.json({ object: 'list', data: Object.values(providers).map((provider) => ({ id: provider.id, object: 'model', owned_by: 'local' })) }));

  app.post('/v1/chat/completions', async (c) => {
    const contentLength = Number(c.req.header('content-length') ?? 0);
    if (contentLength > config.maxBodyBytes) return c.body(JSON.stringify({ error: { message: `Request body exceeds ${config.maxBodyBytes} bytes`, type: 'invalid_request_error' } }), 413, { 'content-type': 'application/json' });
    const parsed = requestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.body(JSON.stringify({ error: { message: parsed.error.message, type: 'invalid_request_error' } }), 400, { 'content-type': 'application/json' });

    const { model, stream } = parsed.data;
    const messages = normalizeMessages(parsed.data.messages);
    let provider;
    try { provider = resolveProvider(model); } catch (error) { return errorResponse(error instanceof Error ? error.message : 'Unsupported provider', 'invalid_request_error', 400); }
    const id = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
    c.req.raw.signal.addEventListener('abort', () => controller.abort(), { once: true });
    let answer: string;
    try {
      answer = await queue.run(() => completeForProvider(provider, messages, { signal: controller.signal }));
    } catch (error) {
      if (controller.signal.aborted) return errorResponse('The provider request timed out or was cancelled', 'timeout_error', 504, 'provider_timeout');
      return errorResponse(error instanceof Error ? error.message : 'Browser request failed', 'server_error', 500);
    } finally { clearTimeout(timer); }

    if (!stream) return c.json({ id, object: 'chat.completion', created, model, choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }], usage: null });
    const encoder = new TextEncoder();
    const body = new ReadableStream({ start(streamController) {
      const send = (chunk: CompletionChunk | '[DONE]') => streamController.enqueue(encoder.encode(`data: ${chunk === '[DONE]' ? '[DONE]' : JSON.stringify(chunk)}\n\n`));
      send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] });
      for (const part of answer.match(/.{1,80}/gs) ?? []) send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: part }, finish_reason: null }] });
      send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }); send('[DONE]'); streamController.close();
    } });
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' } });
  });
  return app;
}
