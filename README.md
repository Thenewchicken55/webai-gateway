# webai-gateway

A local, unofficial OpenAI-compatible gateway that drives multiple AI web interfaces with Playwright, using your own accounts and one persistent browser profile per provider.

This is the merged successor to this project's TypeScript `copilot-gui-api` and the Python [`webai-gateway`](deprecated/README.md): the Python gateway's typed errors, per-site queues, selector overrides, challenge detection, debug endpoints and streaming behavior now live here. The Python tree is frozen and deprecated.

## Documentation

Start with [`docs/README.md`](docs/README.md) for the handoff pack: architecture, conventions, testing, known issues, TODOs and decision records. Task guides: [getting started](docs/GETTING_STARTED.md), [selector cookbook](docs/SELECTORS.md), [OpenCode](docs/OPENCODE.md).

## Requirements

- Bun 1.3+ (scripts run through Bun; Node is not needed to run the gateway)
- Accounts for whichever providers you want to use
- Chrome, Chromium, Brave or Edge (Playwright's bundled Chromium is used as a fallback)

## Setup

```bash
bun install
bun run login copilot
bun start
```

Run `bun install` in the repo before anything else, and again after pulling changes to `package.json`. The repo turns off Bun's run-time auto-install (`bunfig.toml`): without `node_modules`, Bun would fetch the newest packages into its global cache, ignoring `bun.lock`, which is how `Cannot find module 'hono/ws'` happened. Now any `bun` command without `node_modules` stops and tells you to run `bun install`.

`login` opens a **Chrome window driven by Playwright with its automation flag removed** on `playwright-profile/<provider>/`. That is the same browser and cookie jar the gateway uses, so the session can actually be read back; Chrome's own keychain-encrypted cookies cannot be read by Playwright. Sign in with your own account, complete any challenge yourself, then press Enter in the terminal (or close the window once the chat is visible). The profile is git-ignored.

`login` then verifies the session in that same window, so it exits 1 instead of printing "Session saved" when the profile is still signed out. Microsoft now redirects `copilot.microsoft.com` to `copilot.com`; a profile signed in on the old host has to sign in once more on the new one.

Each provider has its own profile, so accounts are isolated and can run at the same time. Upgrading from the old shared profile layout means logging in once per provider you use.

Check the session without sending a prompt:

```bash
bun run check copilot
# {"site":"copilot","status":"ok"}
```

## Supported providers

| Model id | Aliases | Site |
|---|---|---|
| `copilot` | `microsoft-copilot`, `bing` | copilot.com (redirects from copilot.microsoft.com) |
| `m365` | `ms365`, `microsoft-365`, `copilot-enterprise`, `copilot-chat`, `enterprise` | m365.cloud.microsoft (work/school account) |
| `chatgpt` | `gpt`, `openai` | chatgpt.com |
| `claude` | `anthropic` | claude.ai |
| `gemini` | `google` | gemini.google.com |
| `google-ai-studio` | `ai-studio` | aistudio.google.com |
| `deepseek` | | chat.deepseek.com |
| `grok` | `xai` | grok.com |
| `perplexity` | `pplx` | perplexity.ai |
| `devin` | | app.devin.ai |
| `qwen` | `tongyi`, `qwen-chat` | chat.qwen.ai (free, starts a chat without an account) |
| `zai` | `glm`, `zhipu`, `chatglm` | chat.z.ai (free GLM chat; sometimes shows a slider challenge) |
| `kimi` | `moonshot` | kimi.com (guest chat; may ask you to sign in) |
| `brave` | `leo`, `brave-ask` | search.brave.com/ask (Brave Leo, no account) |
| `duckduckgo` | `duck`, `duck-ai`, `ddg` | duck.ai (no account) |
| `lumo` | `proton`, `proton-lumo` | lumo.proton.me (Proton's free assistant, no account) |
| `google-ai-mode` | `ai-mode` | google.com AI Mode search (no account) |

`webai/<id>` is accepted too, so existing webai-gateway clients keep working. Provider UIs may require separate sign-in, paid access, regional availability, or updated selectors.

The account-free sites (`qwen`, `zai`, `kimi`, `brave`, `duckduckgo`, `lumo`, `google-ai-mode`) are useful as overflow: they answer without `bun run login`. Composers were checked against the live pages, and Brave and Lumo were driven end to end (prompt sent, reply read back). The others are best effort: a site can render a consent dialog, a slider challenge or a login prompt on a fresh profile, and its reply container may still need a one-line `sites.<id>.selectors` override after `bun run doctor <id>`. Anything else with a chat box can be added without code through [`providers`](#custom-providers).

### `auto`: spread requests, fail over on limits

```bash
curl http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"Explain recursion briefly."}]}'
```

`auto` (aliases `free`, `any`, `router`) is not a site: it walks every enabled provider in order and answers from the first one that works. When a site reports a usage limit, a full queue, a login wall, a challenge or drifted selectors, the same conversation is retried on the next provider — the next site gets the **full flattened history**, so the reply continues where the limit stopped it. The site that served the turn is remembered for that conversation, so later turns keep using it instead of bouncing. Only providers with no reply yet can take over: once streamed text has reached the client the answer is never spliced.

A named model also fails over to the remaining providers by default (`router.fallback`); set it to `false` to pin the request. Every response carries `x-webai-provider: <id>`, which names the site that actually answered, and `429`/`503` errors still list their `code` when every attempt failed.

### Custom providers

Any other free AI UI — NotebookLM, a private deployment, a site added next month — can be declared in `gateway.config.json` without touching the code:

```json
{
  "providers": {
    "notebooklm": {
      "label": "NotebookLM",
      "url": "https://notebooklm.google.com/",
      "selectors": {
        "input": ["textarea"],
        "send": ["button[aria-label*=\"Submit\"]"],
        "assistant": [".chat-message"],
        "loggedOut": ["a[href*=\"accounts.google.com\"]"]
      }
    }
  }
}
```

The id becomes a model name (`"model": "notebooklm"`). `input` and `assistant` are required; `send`, `stop`, `loggedIn`, `loggedOut`, `humanChallenge`, `errorBanner`, `modelOpen` and `model` are optional. `hostSuffixes` defaults to the URL's host and `loginUrlPatterns` to `/login`, `/signin`, `/auth`, so a login redirect is reported as `needs_login` instead of a timeout. Profile directories, queues and `sites.notebooklm` overrides work exactly like a built-in. Bad entries are logged and skipped at startup.

## Try it in a browser

Open `http://127.0.0.1:8787/ui` while the gateway runs (or just `http://127.0.0.1:8787/` — a browser gets the page, API clients still get JSON). The built-in page lists every enabled model with `auto` first, streams replies over SSE, shows which provider actually answered and how long it took, keeps a conversation (`keep context` sends `x-conversation-id`), and attaches images/files through the same upload path as the API.

## API

```bash
curl http://localhost:8787/health
curl http://localhost:8787/v1/models
curl http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"copilot","messages":[{"role":"user","content":"Explain recursion briefly."}]}'
```

Streaming uses OpenAI SSE framing and is emitted **incrementally** as the page grows:

```bash
curl -N http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"copilot","stream":true,"messages":[{"role":"user","content":"Give me three names for a cat."}]}'
```

Point any OpenAI-compatible client at `http://localhost:8787/v1`, use a provider id as the model, and omit an API key (or send a placeholder) unless `API_KEY` is set. Works with the OpenAI SDK, aider and OpenCode:

```ts
import OpenAI from 'openai';

const client = new OpenAI({ baseURL: 'http://localhost:8787/v1', apiKey: 'local' });
const result = await client.chat.completions.create({
  model: 'gemini',
  messages: [{ role: 'user', content: 'Summarize this project.' }],
});
console.log(result.choices[0].message.content);
```

## Behavior

- Requests to the **same provider** are queued FIFO and run one at a time; a per-site minimum delay (default 5 s) separates them.
- Requests to **different providers** can run in parallel because each has its own browser.
- Each request opens a fresh chat by default, with the whole `messages` array flattened into one prompt. Aider's system instructions are preserved when long conversations are trimmed to `COMPOSER_MAX_CHARS`.
- Add `x-profile: <name>` to address a second signed-in account: `bun run login claude work` signs it in, its data lives in `playwright-profile/claude@work`, and requests without the header keep using the default profile. Queues stay per provider, so profiles share its minimum delay and rate limit.
- Send `x-conversation-id: <id>` (or `conversation_id` in the body) to reuse one chat page instead: the first turn sends the flattened history and later turns send only the newest user message, letting the web UI keep its own transcript. Idle conversations close after `CONVERSATION_TTL_MS`, at most `MAX_CONVERSATIONS` are kept (LRU), and a failed turn drops its page so the next turn starts fresh with the full history. `DELETE /debug/conversations/<provider>/<id>` resets one explicitly.
- Replies are the DOM converted to light markdown (code fences, lists, bold, links), not just visible text.
- `usage` is a chars/4 estimate; web UIs report none.
- `temperature` and `max_tokens` are ignored.
- Images and files are uploaded: `image_url` parts (base64 data URLs) and `file` parts (`filename`, `file_data`, `mime_type`) become real uploads on the site's file input before the prompt is typed, with an `[attached: name]` placeholder left in the text. A site with no file input answers `400 unsupported_feature` instead of silently dropping the file; set `sites.<id>.selectors.fileInput` to point at its upload control.
- Remote `https://` image URLs are fetched server-side only with `ALLOW_REMOTE_IMAGES=true` (default off). The fetch is guarded: public hosts only (loopback, private, link-local and `.local`/`.internal` names are refused, so the gateway cannot be turned into an SSRF proxy into your network), image content types only, the upload size cap, and a timeout. `REMOTE_IMAGE_ALLOWLIST=a.com,b.com` narrows it further; with the flag off remote URLs stay as a text placeholder.
- Tool/function calling is off by default: a request with `tools` or `functions` is rejected with `400 unsupported_feature`. With `TOOL_EMULATION=true` the gateway adds the tool definitions to the prompt, accepts one JSON-encoded tool call in a **non-streaming** reply, and returns it as OpenAI `tool_calls` (`finish_reason: "tool_calls"`). This is prompt-based best effort, not a real function API; streaming with tools stays rejected, and it needs a fresh chat per turn (omit `x-conversation-id`).
- Queue-full and rate-limit responses (429) include `Retry-After`.

## Errors

Errors are OpenAI-shaped and typed, so a login wall is not mistaken for a stale selector:

```json
{"error":{"message":"...","type":"webai_needs_login","code":"needs_login","site":"claude"}}
```

| HTTP | code | meaning |
|---|---|---|
| 400 | `invalid_request` | bad body, unknown model |
| 400 | `unsupported_feature` | `tools`/`functions` sent; this gateway has no function calling |
| 401 | `invalid_api_key` | wrong/missing bearer when `API_KEY` is set |
| 503 | `auth_misconfigured` | `API_KEY_FILE` is set but missing or empty; `/v1` and `/debug` stay closed (`bun start` refuses to start) |
| 429 | `queue_full` | too many requests queued for that site |
| 429 | `rate_limited` | the site itself shows a limit message; not retried |
| 503 | `needs_login` | login wall or login redirect; run `bun run login <site>` |
| 503 | `needs_human` | captcha/Cloudflare/block page; solve it yourself |
| 503 | `site_disabled` | provider disabled in `gateway.config.json` |
| 502 | `adapter_error` | selectors drifted or the page is in an unexpected state |
| 502 | `stream_rewritten` | streaming only: the page rewrote text already sent as SSE deltas; retry with `"stream": false` |
| 504 | `response_timeout` | no first token in time, or the response exceeded its limit |

Captchas are never solved, limits are never retried, and nothing tries to evade a challenge.

## Configuration

Environment (defaults shown). Copy [`.env.example`](.env.example) to `.env` and adjust; Bun loads it automatically and `.env` is git-ignored.

```bash
HOST=127.0.0.1
PORT=8787
HEADLESS=false
PROFILE_DIR=./playwright-profile     # one subdirectory per provider and profile
BROWSER_EXECUTABLE_PATH=/path/to/chrome
API_KEY=change-me                    # auth stays off when unset
API_KEY_FILE=./config/api_key        # optional key file, mode 600; if set, it must exist and be non-empty
REQUEST_TIMEOUT_MS=300000
MAX_BODY_BYTES=2000000
MAX_MESSAGES=128
MAX_MESSAGE_CHARS=200000
COMPOSER_MAX_CHARS=8000
DEBUG_DIR=./debug
LOG_LEVEL=info                       # silent turns request logs off
MAX_REQUESTS_PER_BROWSER=200         # recycle each profile's browser after N requests (0 disables)
CONVERSATION_TTL_MS=1800000          # close an idle conversation page after 30 min
MAX_CONVERSATIONS=8                  # LRU cap across providers
TOOL_EMULATION=false                 # one-turn tool_calls emulation (non-streaming)
MAX_UPLOAD_BYTES=1400000             # total decoded attachment budget per request (base64 fits in MAX_BODY_BYTES)
MAX_UPLOAD_FILES=10                  # attachments allowed per request
ALLOW_REMOTE_IMAGES=false            # fetch remote https:// image URLs server-side (SSRF-guarded)
REMOTE_IMAGE_ALLOWLIST=              # optional comma-separated hosts when ALLOW_REMOTE_IMAGES is on
REMOTE_IMAGE_TIMEOUT_MS=10000        # per-image fetch timeout
CONFIG_FILE=./gateway.config.json
```

Setting `API_KEY_FILE` asks for auth: if that file is missing or empty, `bun start` refuses to start instead of silently running without a key. `API_KEY=$(cat config/api_key) bun start` uses a generated key; `bun run keygen` writes one (mode 600) to `API_KEY_FILE` or `./config/api_key` without printing it.

Per-site settings and selector overrides go in `gateway.config.json` (git-ignored; see [`gateway.config.example.json`](gateway.config.example.json)):

```json
{
  "sites": {
    "claude": { "headless": false, "minDelayMs": 5000, "settleMs": 2500, "model": "Sonnet 4.5", "uploadTimeoutMs": 60000 },
    "devin": { "enabled": false },
    "gemini": { "selectors": { "input": ["rich-textarea div.ql-editor[contenteditable=\"true\"]"] } }
  },
  "router": { "order": ["qwen", "kimi", "claude"], "maxAttempts": 4, "cooldownMs": 900000, "fallback": true }
}
```

Per-site `streamFinal: true` makes the gateway wait for the finished reply and send it as one SSE delta, for sites that re-render text while it streams (`lumo` ships with it). `router` tunes `auto` and failover: `order` is the preferred site list (anything omitted follows in registry order), `maxAttempts` caps how many sites one request may try (default 5), `cooldownMs` is how long a site is skipped after a limit or login wall (default 15 min; queue-full and timeouts cool down much less), `fallback` lets named models continue elsewhere (default `true`), and `sticky` keeps a conversation on the site that served it (default `true`).

Selector groups per site: `input`, `send`, `stop`, `assistant`, `loggedOut`, `loggedIn`, `humanChallenge`, `errorBanner`, plus optional `modelOpen` (the picker button), `model` (the options) and `fileInput` (an `<input type="file">`, hidden is fine; it defaults to `input[type="file"]`). See [docs/SELECTORS.md](docs/SELECTORS.md) for a cookbook on finding and overriding them. Set `sites.<id>.model` to the option's visible text to choose a model before each new chat; labels are matched exactly (whitespace-normalized), a single substring match is accepted for decorated labels only after the picker stops changing (so a late-rendering exact option still wins), and an ambiguous match fails with `adapter_error` instead of clicking the first option. That is per provider, so two configs can target different plans on the same site.

`gateway.config.json` is re-read when its modification time changes, so edits apply on the next request without a restart. Every response carries an `x-request-id` (or echoes the one you send), and each request writes one JSON log line with `queue_ms`, `first_token_ms` and `ms` — never message content. Set `LOG_LEVEL=silent` to turn that off. `/debug/sites` also shows the last 20 results per provider, and `/debug/conversations` lists the live conversation pages.

## CLI

```bash
bun start                          # serve on 127.0.0.1:8787
bun run login copilot              # Playwright-driven Chrome, automation flag off
bun run login copilot work         # sign in a second account, used with x-profile: work
bun run check [provider...]        # login/status probe, exit 1 if any provider is not ok
bun run check --profile work       # probe the account signed in as `work`
bun run doctor claude              # status + per-selector report + screenshot/DOM artifacts
bun run doctor --profile work --all  # every enabled provider, second account
bun run models                     # list model ids
bun run keygen                     # write an API key file (mode 600)
bun run gateway --version          # print the version (also --help)
```

## Debugging when a site changes

Every failure saves `debug/<time>-<site>-<reason>/{screenshot.png,dom.html,meta.json}`; the path is appended to the error message. `meta.json` includes a per-selector count/visible report.

With the server running (auth required when `API_KEY` is set):

```bash
curl http://127.0.0.1:8787/debug/sites
curl -X POST http://127.0.0.1:8787/debug/claude/check
curl http://127.0.0.1:8787/debug/claude/selectors
curl -X POST http://127.0.0.1:8787/debug/claude/capture
curl -X POST http://127.0.0.1:8787/debug/claude/release   # free every account of the provider
curl http://127.0.0.1:8787/debug/conversations             # live conversation pages
curl -X DELETE http://127.0.0.1:8787/debug/conversations/claude/demo-1
```

Add `?profile=<name>` (or send `x-profile`) to a page-touching debug call to inspect a second account; `POST /debug/<provider>/release?profile=<name>` frees just that account, while omitting it frees all of the provider's accounts.

Page-touching debug calls (`check`, `selectors`, `capture`, `release`, conversation reset) answer 400 `site is busy` while that site has a completion running or queued, and completions sent during one wait for it, so the two never share a page.

Debug output can contain your conversations and account details; it stays local and is git-ignored.

## Development

```bash
bun run typecheck   # checks src and test
bun run test        # LOG_LEVEL=silent, generous browser timeout
bun run test:coverage
bun run lint        # Biome format + lint
bun run format      # rewrite formatting in place
bun run e2e:mock    # start the real server against the mock page and test it over HTTP
```

Tests cover provider resolution and selector groups, prompt trimming, the per-site queue (serialization, minimum delay, queue-full, failure recovery), route validation, error taxonomy, conversation-id sanitizing, profile separation and tool-emulation parsing. Mock-page tests drive the real adapter against a local fixture in headless Chromium (streaming, markdown rewrite, model picker, conversation turns, login wall, captcha, site limit, timeout, debug artifacts); they skip when no browser is available. `bun run e2e:mock` starts the actual server (headless, temp profile) with `copilot` pointed at that fixture and checks health, models, non-stream and stream completions, a configured model, conversations, debug routes and auth off/on/key file/broken key file over HTTP.

## Smoke test against a real account

After `bun run login <provider>`, run `bun run smoke <provider>` (for example `bun run smoke copilot`). It uses a running gateway or starts one, then checks health, models, that you are signed in, a non-stream reply, a streamed reply and a two-turn conversation: four short prompts in total. Each failed step prints what to do next; the exit code is 0 only when all pass. When a step fails it also prints a diagnostic block (Bun/OS/dependency versions, the gateway's startup log, each failed step's error, which selectors matched on the page, and where debug artifacts were saved). Paste the whole block into an issue: it is redacted (no cookies, tokens or API keys; env vars are shown as set/unset; URLs lose their query), while the artifact files themselves stay on your machine. Options: `--base http://127.0.0.1:8787`, `--profile work`; it sends `API_KEY` (or the `API_KEY_FILE` key) when set.

## Deprecated code

[`deprecated/webai-gateway/`](deprecated/webai-gateway/) is a snapshot of the original Python/FastAPI implementation (upstream `Thenewchicken55/webai-gateway` at `828b1d7`). It is kept for reference only: no dependencies are installed, nothing imports it, and it is no longer maintained. See [`deprecated/README.md`](deprecated/README.md) for the feature mapping.

## Caveats

This is UI automation, not an official API for any provider. Use it personally and reasonably; automated access may be affected by provider terms, rate limits, login challenges, or UI changes. Selectors are best-effort and can drift. Requests are serialized per provider because one tab cannot reliably process parallel prompts. Never expose this server to an untrusted network without authentication and request limits.

## License

MIT. See [LICENSE](LICENSE).
