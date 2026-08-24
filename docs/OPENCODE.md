# OpenCode setup

This project exposes an OpenAI-compatible endpoint that OpenCode can use as a custom provider.

## 1. Start the server

From the project directory:

```bash
bun run login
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

Open your OpenCode configuration file and add a custom OpenAI-compatible provider. The exact config location and schema depend on your OpenCode version, so use its provider documentation or config editor. The values are:

- **Provider type:** OpenAI-compatible / OpenAI
- **Base URL:** `http://127.0.0.1:8787/v1`
- **API key:** `local` when `API_KEY` is unset
- **Model:** one of `copilot`, `chatgpt`, `gpt`, `claude`, `gemini`, `google-ai-studio`, `deepseek`, `grok`, `perplexity`, or `devin`

Example generic provider configuration:

```json
{
  "provider": "local-web-ai",
  "baseURL": "http://127.0.0.1:8787/v1",
  "apiKey": "local",
  "model": "copilot"
}
```

If your server was started with an API key:

```bash
API_KEY=change-me bun start
```

configure OpenCode with API key `change-me` instead.

## 3. Test from OpenCode

Start a small request using the configured provider and model. Begin with a short prompt because the request is handled by a visible browser session and the upstream website may take time to respond.

Try each provider by changing only the model name:

```text
copilot
chatgpt
claude
gemini
google-ai-studio
deepseek
grok
perplexity
devin
```

## Troubleshooting

- **Root URL:** `/` now returns service information; use `/health` for a health check and `/v1/models` for model discovery.
- **Connection refused:** confirm `bun start` is still running and that OpenCode uses port `8787`.
- **401:** match OpenCode's API key with the server's `API_KEY`.
- **Timeout/empty response:** run `bun run login` in headed mode and confirm that the selected provider is logged in and its UI is usable.
- **Browser launch failure:** set `BROWSER_EXECUTABLE_PATH` to a compatible Chrome/Chromium binary.
- **OpenCode rejects the provider:** check its current custom-provider schema; some versions require a provider ID, model object, or environment variable rather than the generic JSON shown above. The server accepts `tool` and `developer` messages and flattens array-based text content.

This integration uses unofficial web UI automation. It is not equivalent to an official provider API and may break when provider websites change.
