# Getting started

## 1. Install prerequisites

Install Bun 1.3+ and make sure you have an account for every web provider you intend to use.

```bash
bun --version
```

## 2. Install the project

```bash
bun install
```

You do **not** need Playwright's bundled Chromium if Chrome, Chromium, Brave or Edge is installed; the launcher finds it automatically. If none is installed:

```bash
bun run install-browser
```

On macOS versions Playwright no longer supports, point it at an existing browser:

```bash
BROWSER_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" bun run login copilot
```

## 3. Log in once per provider

```bash
bun run login copilot
```

This opens a **Chrome window driven by Playwright with its automation flag removed** using `playwright-profile/copilot/`. It is the same browser and cookie jar the gateway uses, so the session can be read back; Chrome's own keychain-encrypted cookies cannot be decrypted by Playwright. Sign in manually, solve any captcha yourself, then press **Enter in the terminal** while the window stays open (or close the window once the chat is visible). Cookies stay in that provider's profile directory, which is git-ignored.

Copilot now lives at `copilot.com` (Microsoft redirects `copilot.microsoft.com` there). The login command opens the current address and verifies the session in the same window. If it still sees a sign-in page it exits 1 and asks you to sign in again; it never reports a session it could not confirm.

Other providers are independent:

```bash
bun run login m365      # work/school Microsoft account
bun run login claude
bun run login gemini
```

One profile can only be open in one browser at a time. If the server is running, release the profile first:

```bash
curl -X POST http://127.0.0.1:8787/debug/<provider>/release
```

Verify without sending a prompt:

```bash
bun run check copilot
# {"site":"copilot","profile":"default","status":"ok"}

bun run check                 # every enabled provider
bun run check --profile work  # the account signed in as `work`
```

A profile can be reused after any Chrome update; nothing about your password is stored by this project.

## 4. Start the API

```bash
bun start
```

Default address: `http://127.0.0.1:8787`.

```bash
curl http://127.0.0.1:8787/health
curl http://127.0.0.1:8787/healthz
curl http://127.0.0.1:8787/v1/models
```

## 5. Send a completion

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"claude","messages":[{"role":"user","content":"Say hello."}]}'
```

Streaming responses use OpenAI-compatible SSE framing and arrive incrementally:

```bash
curl -N http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"gemini","stream":true,"messages":[{"role":"user","content":"List three colors."}]}'
```

Supported model ids: `copilot`, `m365`, `chatgpt`, `claude`, `gemini`, `google-ai-studio`, `deepseek`, `grok`, `perplexity`, `devin`. The `webai/` prefix is accepted, and OpenCode's `tool`/`developer` messages and array-based text parts are normalized.

To continue an existing chat instead of opening a new one every turn, send a conversation id:

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -H 'x-conversation-id: demo-1' \
  -d '{"model":"claude","messages":[{"role":"user","content":"Say hello."}]}'
```

The first turn sends the whole flattened history; later turns send only the newest user message and the web UI keeps its own transcript. Idle pages are closed after `CONVERSATION_TTL_MS` and at most `MAX_CONVERSATIONS` are kept.

### A second account

Sign in another profile, then select it per request:

```bash
bun run login claude work
curl http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -H 'x-profile: work' \
  -d '{"model":"claude","messages":[{"role":"user","content":"Say hello."}]}'
```

Each profile has its own browser and cookie jar under `playwright-profile/<provider>@<profile>`; requests without `x-profile` keep using the default profile. The per-provider queue is shared, so both accounts obey the same minimum delay.

## Errors you will actually see

| HTTP | code | what to do |
|---|---|---|
| 400 | `unsupported_feature` | the client sent `tools`/`functions`; use a text or whole-file edit mode, or set `TOOL_EMULATION=true` for one-turn, non-streaming emulation |
| 503 | `needs_login` | `bun run login <provider>` |
| 503 | `needs_human` | solve the captcha/Cloudflare challenge yourself in a headed login window |
| 429 | `queue_full` | wait; requests to one provider are queued and delayed |
| 429 | `rate_limited` | the site says slow down; nothing retries |
| 504 | `response_timeout` | the page never produced a reply; check `debug/` artifacts |
| 502 | `adapter_error` | selectors drifted; run `bun run doctor <provider>` |

## Configuration

```bash
HOST=127.0.0.1
PORT=8787
HEADLESS=false
PROFILE_DIR=./playwright-profile
BROWSER_EXECUTABLE_PATH=/path/to/chrome
REQUEST_TIMEOUT_MS=300000
MAX_BODY_BYTES=2000000
MAX_MESSAGES=128
MAX_MESSAGE_CHARS=200000
COMPOSER_MAX_CHARS=8000
DEBUG_DIR=./debug
LOG_LEVEL=info
MAX_REQUESTS_PER_BROWSER=200
CONVERSATION_TTL_MS=1800000
MAX_CONVERSATIONS=8
TOOL_EMULATION=false
MAX_UPLOAD_BYTES=1400000
MAX_UPLOAD_FILES=10
ALLOW_REMOTE_IMAGES=false
REMOTE_IMAGE_ALLOWLIST=
REMOTE_IMAGE_TIMEOUT_MS=10000
API_KEY=change-me
API_KEY_FILE=./config/api_key
CONFIG_FILE=./gateway.config.json
```

`REQUEST_TIMEOUT_MS` bounds each provider generation once it leaves the queue; time spent queued for that provider is bounded by `maxQueue` instead, so a busy queue does not cause a premature timeout.

`MAX_UPLOAD_BYTES` / `MAX_UPLOAD_FILES` bound image/file attachments per request; remote `https://` image URLs are fetched server-side only with `ALLOW_REMOTE_IMAGES=true`, and `REMOTE_IMAGE_ALLOWLIST=a.com,b.com` can pin the hosts. A provider whose upload never settles fails fast with `adapter_error`; tune the wait with `sites.<id>.uploadTimeoutMs` (default 60000).

`COMPOSER_MAX_CHARS` caps what actually gets typed into the web composer, independent of `MAX_MESSAGE_CHARS`. Agentic clients attach a system prompt and tool schemas to every request; a consumer chat composer fails or hangs on tens of thousands of characters in one paste, so only the most recent content is sent and the oldest is dropped first. System instructions are preserved separately because clients like aider need them to parse the reply.

`gateway.config.json` overrides per-site behavior and selectors without code edits, and is re-read on change (no restart needed):

```json
{
  "sites": {
    "chatgpt": { "headless": false },
    "claude": { "minDelayMs": 8000, "model": "Sonnet 4.5" },
    "gemini": { "selectors": { "input": ["rich-textarea div.ql-editor[contenteditable=\"true\"]"] } }
  }
}
```

## Debugging

```bash
bun run doctor claude     # status, selector match report, screenshot/DOM artifacts
bun run doctor --profile work --all  # every enabled provider, second account
bun run check             # all enabled providers
```

With the server running:

```bash
curl http://127.0.0.1:8787/debug/sites
curl -X POST http://127.0.0.1:8787/debug/claude/check
curl http://127.0.0.1:8787/debug/claude/selectors
curl -X POST http://127.0.0.1:8787/debug/claude/capture
curl -X POST http://127.0.0.1:8787/debug/claude/release
curl -X POST 'http://127.0.0.1:8787/debug/claude/check?profile=work'
```

`check`, `selectors`, `capture` and `release` accept `?profile=<name>` (or
`x-profile`) for a second account. Without it, `release` frees every account of
the provider.

Failures write `debug/<time>-<site>-<reason>/{screenshot.png,dom.html,meta.json}`.

## OpenAI SDK clients

Base URL `http://127.0.0.1:8787/v1`, a provider id as the model, and the configured API key or a placeholder when authentication is off.

## Development and verification

```bash
bun run typecheck
bun test
```

The automated tests do not log into real services. After signing in, run the live smoke test: `bun run smoke <provider>` (it starts the gateway if needed and prints a fix for each failed step). `bun run e2e:mock` runs the whole server against the local mock page with no account.

## Troubleshooting

- **Browser installation fails:** set `BROWSER_EXECUTABLE_PATH` to a compatible installed Chrome/Chromium binary.
- **`needs_login` again after it worked:** the profile expired; run `bun run login <provider>`.
- **`needs_human`:** Cloudflare or a captcha is challenging the session. Solve it in the login window; the gateway never bypasses it.
- **Empty response or timeout:** run `bun run doctor <provider>`, inspect `debug/`, and update that provider's selectors (in `gateway.config.json` first, code second).
- **401 response:** `API_KEY` is set; send `Authorization: Bearer <key>` or `x-api-key`.
- **`Refusing to start: API_KEY_FILE=...`:** the key file you named is missing or empty. Run `bun run keygen`, fix the path, or unset `API_KEY_FILE` for no-auth local mode.
- **`stream_rewritten` in a stream:** the site re-rendered text that was already streamed. Retry with `"stream": false` and report it with the `debug/` artifacts.
- **Port already in use:** `PORT=8788 bun start`.
