# OpenCode setup

This project exposes an OpenAI-compatible endpoint that OpenCode can use as a custom provider.

## 1. Start the server

From the project directory:

```bash
bun run login copilot
bun start
```

Keep the server terminal running. The default base URL is:

```text
http://127.0.0.1:8787/v1
```

Verify it first:

```bash
curl http://127.0.0.1:8787/health
curl http://127.0.0.1:8787/v1/models
```

## 2. Configure OpenCode

Add a custom OpenAI-compatible provider. The exact config location and schema depend on your OpenCode version, so use its provider documentation or config editor. The values are:

- **Provider type:** OpenAI-compatible / OpenAI
- **Base URL:** `http://127.0.0.1:8787/v1`
- **API key:** `local` when `API_KEY` is unset
- **Model:** one of `copilot`, `m365`, `chatgpt`, `claude`, `gemini`, `google-ai-studio`, `deepseek`, `grok`, `perplexity`, `devin`

Example generic provider configuration:

```json
{
  "provider": "local-web-ai",
  "baseURL": "http://127.0.0.1:8787/v1",
  "apiKey": "local",
  "model": "copilot"
}
```

If the server was started with an API key:

```bash
API_KEY=change-me bun start
```

configure OpenCode with API key `change-me` instead. `bun run keygen` writes a random key to `config/api_key` (mode 600) if you prefer not to choose one; start with `API_KEY=$(cat config/api_key) bun start`.

## 3. Test from OpenCode

Start a small request using the configured provider and model. Begin with a short prompt because the request is handled by a visible browser session and the upstream website may take time to respond.

Try each provider by changing only the model name:

```text
copilot
m365
chatgpt
claude
gemini
google-ai-studio
deepseek
grok
perplexity
devin
```

## How requests are handled

- One request at a time per provider, with a minimum delay (default 5 s) between them; other providers run independently.
- A full queue answers `429 queue_full` rather than piling up browser work.
- OpenCode's `tool` and `developer` messages and array-based text content are accepted and flattened for the web composer.
- `COMPOSER_MAX_CHARS` (default 8000) limits what is pasted into the page, keeping the system prompt and the newest turns.
- Streaming responses arrive incrementally over SSE.

## Troubleshooting

- **Root URL:** `/` returns service information; use `/health` (or `/healthz`) for a health check and `/v1/models` for model discovery.
- **Connection refused:** confirm `bun start` is still running and that OpenCode uses port `8787`.
- **401:** match OpenCode's API key with the server's `API_KEY`.
- **400 `unsupported_feature`:** OpenCode sent `tools`/`functions`; chat web UIs have no function calling, so use its text or whole-file edit mode, or set `TOOL_EMULATION=true` (one non-streaming emulated tool turn).
- **503 `needs_login`:** run `bun run login <provider>`.
- **503 `needs_human`:** solve the captcha/Cloudflare challenge in a headed login window.
- **429 `rate_limited`:** the site itself is limiting you; wait and retry later.
- **Timeout or empty response:** run `bun run doctor <provider>` and inspect `debug/`.
- **Browser launch failure:** set `BROWSER_EXECUTABLE_PATH` to a compatible Chrome/Chromium binary.
- **OpenCode rejects the provider:** check its current custom-provider schema; some versions require a provider ID, model object, or environment variable rather than the generic JSON shown above.

This integration uses unofficial web UI automation. It is not equivalent to an official provider API and may break when provider websites change.
