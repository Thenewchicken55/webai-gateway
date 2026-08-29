# Getting started

## 1. Install prerequisites

Install Bun 1.3+ and ensure you have an account for every web provider you intend to use.

```bash
bun --version
```

## 2. Install the project

```bash
bun install
bun run install-browser
```

If the managed browser cannot be installed on your macOS version, point Playwright at an existing Chrome/Chromium executable. The launcher automatically detects standard macOS Chrome, Chrome Canary, Chromium, and Edge paths; use the environment variable for a custom install:

```bash
BROWSER_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" bun run login copilot
```

If you see `Executable doesn't exist at ...ms-playwright...`, Playwright's managed browser is missing. Either run `bun run install-browser` or use the executable-path override above. `bun run login copilot` must be run in headed mode so you can authenticate manually.

## 3. Authenticate providers

Run the interactive login flow:

```bash
bun run login copilot
```

A visible browser opens the selected provider. Start with `bun run login copilot`; sign in manually, complete MFA or anti-bot challenges, and press Enter in the terminal. Credentials are not stored by this application; browser cookies are stored in the ignored `playwright-profile/` directory. You can authenticate another provider later with `bun run login claude`, for example.

To use Microsoft 365 Copilot Chat (enterprise) instead of the consumer Copilot, log in with your work or school Microsoft account:

```bash
bun run login m365
```

Then use `"model": "m365"` (aliases: `ms365`, `microsoft-365`, `copilot-enterprise`, `copilot-chat`) in requests. Full features require enterprise Copilot licensing on that account; free-tier M365 accounts see a limited chat.

## 4. Start the API

```bash
bun start
```

The default address is `http://127.0.0.1:8787`. Check it:

```bash
curl http://127.0.0.1:8787/health
curl http://127.0.0.1:8787/v1/models
```

## 5. Send a completion

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"claude","messages":[{"role":"user","content":"Say hello."}]}'
```

Streaming responses use OpenAI-compatible SSE framing:

```bash
curl -N http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"gemini","stream":true,"messages":[{"role":"user","content":"List three colors."}]}'
```

Supported model aliases include `copilot`, `m365`, `chatgpt`, `gpt`, `claude`, `gemini`, `google-ai-studio`, `deepseek`, `grok`, `perplexity`, and `devin`. OpenCode may send `tool` and `developer` messages or array-based text content; this server normalizes those into the browser prompt format.

## Configuration

```bash
HOST=127.0.0.1
PORT=8787
HEADLESS=false
PROFILE_DIR=./playwright-profile
BROWSER_EXECUTABLE_PATH=/path/to/chromium
REQUEST_TIMEOUT_MS=120000
MAX_BODY_BYTES=2000000
MAX_MESSAGES=128
MAX_MESSAGE_CHARS=200000
COMPOSER_MAX_CHARS=8000
API_KEY=change-me
```

`COMPOSER_MAX_CHARS` caps what actually gets typed into the web UI's composer, independent of `MAX_MESSAGE_CHARS`. Agentic clients like OpenCode attach a system prompt and tool schemas to every request; a consumer chat composer reliably fails or hangs if asked to accept tens of thousands of characters in one paste, so only the most recent content (up to this limit) is sent to the page, oldest content is dropped first.

When `API_KEY` is set, send either `Authorization: Bearer change-me` or `x-api-key: change-me`. Keep the server bound to localhost unless you add network-level controls.

## OpenAI SDK clients

Configure the base URL as `http://127.0.0.1:8787/v1`, use a supported provider alias as the model, and use the configured API key or a placeholder when authentication is disabled.

## Development and verification

```bash
bun run typecheck
bun test
```

The automated tests do not log into real services. Run live smoke tests manually after authentication because provider websites, selectors, regions, and account entitlements change frequently.

## Troubleshooting

- **Browser installation fails:** set `BROWSER_EXECUTABLE_PATH` to a compatible installed Chrome/Chromium binary.
- **Login/challenge error:** run `bun run login copilot` with `HEADLESS=false` and complete the challenge manually.
- **Empty response or timeout:** the provider UI likely changed, the account lacks access, or the response is still generating; inspect the visible browser and update that provider's selectors.
- **401 response:** set `API_KEY` on the server and send the matching Bearer token or `x-api-key` header.
- **Port already in use:** start with another port, e.g. `PORT=8788 bun start`.
