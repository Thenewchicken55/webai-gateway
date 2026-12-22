# Architecture

## What this is

A local HTTP server that exposes an OpenAI-compatible `/v1/chat/completions`
endpoint and fulfils each request by driving a signed-in chat web UI in
Playwright. There is no provider API key and no official integration; it is UI
automation on your own accounts, serialized per provider for politeness.

## Request flow

```
client
  │  POST /v1/chat/completions  (+ x-conversation-id, x-profile)
  ▼
Hono (src/server/routes.ts)
  │  refreshConfig(), sweepConversations(), request id, auth, body limit
  │  zod validation → provider resolution → attempt plan (auto / failover)
  │  tools? → reject or prepend emulation instruction
  ▼
ProviderRunner (src/runner.ts)
  │  FIFO per provider, queue_full at maxQueue, minDelayMs between runs
  │  onStart() starts the generation timer (queue wait is not timed)
  ▼
completeWithProvider (src/browser/web-ai.ts)
  │  conversation id? reuse that page, else shared page
  │  noteRequest(profile) → recycle after maxRequestsPerBrowser
  ▼
adapter: openChat → ensureReady → selectModel → sendPrompt → streamReply
  │  streamReply polls the DOM, emits deltas, detects completion
  ▼
Route: JSON response, or SSE chunks via DeltaChannel
```

A request may be tried on several providers. `src/router.ts` plans the attempt
order (the requested site, or every enabled site for `auto`, minus the ones in
cooldown) and the route retries a typed, retryable failure on the next site.
Streaming switches sites only before the first delta, so a client never sees
two answers spliced together; the conversation is handed over by opening a
fresh chat, which receives the whole flattened history.

Each request is one of two shapes:

- **Fresh chat (default):** `flattenMessages()` compresses system + history into
  one prompt (system instructions are preserved separately, tail truncated).
- **Conversation (`x-conversation-id` or body `conversation_id`):** the first
  turn sends the flattened history; later turns send only the newest user
  message and the web UI keeps its own transcript. Failed turns drop the page,
  so the next turn starts fresh with the full history.

## Modules

| Module | Responsibility | Notes |
|---|---|---|
| `src/index.ts` | CLI entry, startup checks, signals, doctor/check/models/keygen | `serve` is the default command |
| `src/config.ts` | env parsing, per-site settings, selector overrides, API key file | `gateway.config.json` is re-read on mtime change |
| `src/providers.ts` | built-in provider definitions, selector groups, custom providers from config | `webai/` model prefix accepted |
| `src/router.ts` | `auto` attempt order, cooldowns, conversation stickiness, failover codes | pure helpers, no browser |
| `src/errors.ts` | `GatewayError` subclasses → HTTP status/code/type/site | clients switch on `code` |
| `src/browser/browser.ts` | contexts keyed `provider::profile`, profile dirs, page reservation, recycling, plain-Chrome login | one browser per account |
| `src/browser/web-ai.ts` | the adapter and diagnostics | all page interaction lives here |
| `src/browser/markdown.ts` + `extract-markdown.page.js` | DOM → light markdown | compiled with `new Function` (see conventions) |
| `src/browser/debug.ts` | `debug/<time>-<site>-<reason>/` artifacts | 700 perms, git-ignored |
| `src/runner.ts` | serial queue, minimum delay, queue cap, last-20 history | one generation per provider |
| `src/conversations.ts` | conversation page sessions, TTL + LRU, sanitizing | pages are pinned against shared-page cleanup |
| `src/tools.ts` | tool normalization, emulation prompt, reply parsing | prompt-based, not a real tool API |
| `src/attachments.ts` | OpenAI content parts → text + upload buffers | data URLs only; no remote fetch |
| `src/log.ts` | one JSON line per event on stdout | never contains prompt/reply text |
| `src/metrics.ts` | in-memory counters behind `/metrics` | per-site codes, latency p50/p95, no content |
| `src/server/routes.ts` | auth, validation, chat handler, SSE, `/debug/*` | the only HTTP surface |

## HTTP surface

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /`, `/health`, `/healthz` | no | liveness and auth mode |
| `GET /v1/models` | yes when `API_KEY` set | enabled providers only |
| `POST /v1/chat/completions` | same | chat, streaming or not |
| `GET /debug/sites` | same | queue depth, browser state, last 20 results |
| `GET /debug/conversations` | same | live conversation keys |
| `DELETE /debug/conversations/:site/:id` | same | reset one conversation page |
| `POST /debug/:site/check` | same | login/status probe |
| `GET /debug/:site/selectors` | same | count + visibility per selector |
| `POST /debug/:site/capture` | same | screenshot/DOM/meta artifacts |
| `POST /debug/:site/release` | same | close every account of that provider |

Request headers: `Authorization: Bearer <key>` or `x-api-key`,
`x-request-id` (echoed), `x-conversation-id`, `x-profile`.

## Error model

All errors are OpenAI-shaped and typed: `invalid_request`, `invalid_api_key`,
`unsupported_feature`, `needs_login`, `needs_human`, `rate_limited`,
`queue_full`, `response_timeout`, `adapter_error`, `site_disabled`,
`cancelled`. Status codes live in `src/errors.ts`; the README has the table.

Rules:

- A login wall or bot check is never retried or circumvented.
- A site-side limit becomes `rate_limited`; nothing retries it.
- Selector drift becomes `adapter_error` and saves artifacts.
- 429 responses include `Retry-After: 5`.

## Data on disk

| Path | Contents | Ignored |
|---|---|---|
| `playwright-profile/<provider>/` | default account cookies | yes |
| `playwright-profile/<provider>@<profile>/` | extra accounts | yes |
| `debug/...` | screenshots, DOM, selector report | yes |
| `config/api_key` | generated key, mode 600 | yes |
| `gateway.config.json` | per-site overrides | yes |
| `deprecated/webai-gateway/` | Python snapshot, reference only | committed |

## Invariants

1. One generation per provider at a time; profiles share that queue.
2. Browser contexts are per provider **and** profile; default keeps the old
   directory layout.
3. Conversation pages are reserved; the shared page must never navigate them.
4. Prompts, replies and cookies never appear in logs.
5. `MAX_BODY_BYTES` is enforced on the bytes actually received.
6. No captcha solving, stealth/fingerprint spoofing, account pooling or
   rate-limit evasion.
7. Auth is opt-in; the server binds `127.0.0.1` by default.
8. Tests must pass without a real provider account (mock page) and without a
   browser (skip).
