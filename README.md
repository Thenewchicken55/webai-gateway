# copilot-gui-api

A local, unofficial OpenAI-compatible API that drives multiple AI web interfaces with Playwright. It uses your accounts, your machine, and a persistent browser profile.

## Requirements

- Node.js 22+
- Accounts for whichever supported web services you want to use

## Setup

```bash
bun install
bun run install-browser
bun run login copilot
bun start
```

`login` opens one visible browser window for the selected provider. Start with `bun run login copilot`, sign in to Copilot there, complete any challenge, and press Enter in the terminal. The session is stored in `playwright-profile/` and is git-ignored. Other providers are optional; pass a different provider alias only when you want to authenticate it.

Configuration:

```bash
HOST=127.0.0.1 PORT=8787 HEADLESS=false PROFILE_DIR=./playwright-profile BROWSER_EXECUTABLE_PATH=/path/to/chromium bun start
```

## Getting started

For a complete setup and troubleshooting guide, see [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md). For OpenCode configuration, see [`docs/OPENCODE.md`](docs/OPENCODE.md).

1. Install Bun 1.3+ (Node.js 22 compatibility is still required by the project).
2. Install dependencies with `bun install`.
3. Install the Playwright browser with `bun run install-browser`.
4. Run `bun run login copilot`, sign in to each web provider you want to use, and press Enter in the terminal.
5. Start the local server with `bun start`.
6. Verify it with `curl http://localhost:8787/health`.

The server listens on `localhost` through the Hono Node adapter by default. Keep the browser session available while requests run. Use `HEADLESS=true` only after confirming every provider works interactively. If Playwright cannot install its managed browser on your operating system, the launcher checks common macOS Chrome/Chromium/Edge locations. For a custom install, set `BROWSER_EXECUTABLE_PATH` to an installed Chrome/Chromium executable. If OpenCode sends `tool` or `developer` messages, they are accepted and flattened for the web UI.

## Supported providers

Use any of these values in the request `model` field: `copilot`, `m365`/`ms365`/`copilot-enterprise` (Microsoft 365 Copilot Chat at m365.cloud.microsoft), `chatgpt`/`gpt`, `claude`, `gemini`, `google-ai-studio`, `deepseek`, `grok`, `perplexity`, or `devin`. Provider web UIs may require separate sign-in, paid access (M365 Copilot Chat requires a work/school Microsoft account with enterprise Copilot licensing for full features), regional availability, or updated selectors.

## API

```bash
curl http://localhost:8787/
curl http://localhost:8787/health
curl http://localhost:8787/v1/models
curl http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"copilot","messages":[{"role":"user","content":"Explain recursion briefly."}]}'

curl http://localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"copilot","stream":true,"messages":[{"role":"user","content":"Give me three names for a cat."}]}'
```

It works with OpenAI-compatible clients by setting the base URL to `http://localhost:8787/v1`, using a provider model such as `copilot`, `chatgpt`, `claude`, `gemini`, `google-ai-studio`, `deepseek`, `grok`, `perplexity`, or `devin`, and omitting an API key or supplying any placeholder accepted by the client. Aider and similar tools can be configured the same way.

## OpenAI-compatible client configuration

Point an OpenAI SDK or compatible tool at `http://localhost:8787/v1` and use one of the provider model names above. For example, the OpenAI JavaScript SDK can use an arbitrary local API key:

```ts
import OpenAI from 'openai';

const client = new OpenAI({ baseURL: 'http://localhost:8787/v1', apiKey: 'local' });
const result = await client.chat.completions.create({
  model: 'gemini',
  messages: [{ role: 'user', content: 'Summarize this project.' }],
});
console.log(result.choices[0].message.content);
```

## Development

```bash
bun run typecheck
bun test
```

Unit tests cover provider alias resolution and queue behavior. Browser smoke tests require real accounts and are intentionally not automated.

## Caveats

This is UI automation, not an official API for any provider. Supported aliases currently include Microsoft Copilot, Microsoft 365 Copilot Chat, ChatGPT/GPT, Claude, Gemini, Google AI Studio, DeepSeek, Grok, Perplexity, and Devin. Use it personally and reasonably; automated access may be affected by provider terms, rate limits, login challenges, or UI changes. These adapters use best-effort selectors and do not guarantee compatibility, account access, or streaming from the upstream site. Requests are serialized because one browser tab cannot reliably process parallel prompts. Never expose this local server to an untrusted network without adding authentication and request limits.

## License

MIT. See [LICENSE](LICENSE).
