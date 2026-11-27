# Deprecated: the Python webai-gateway

`deprecated/webai-gateway/` is a frozen snapshot of the original Python/FastAPI implementation of webai-gateway (upstream [`Thenewchicken55/webai-gateway`](https://github.com/Thenewchicken55/webai-gateway) at commit `828b1d7`).

It is **not maintained, not installed, and not imported** by anything in this repository. Do not fix bugs here; fix them in the TypeScript gateway at the repository root.

## Why it was merged

Both projects wrapped the same consumer chat web UIs behind an OpenAI-compatible API. The TypeScript gateway had better markdown capture, a shared prompt trimmer tuned for aider/OpenCode, and a working Microsoft Copilot/M365 setup; the Python gateway had a stronger operational model (typed errors, per-site queues, selector overrides, challenge detection, debug artifacts). Maintaining two implementations meant fixing every provider UI change twice.

## Feature mapping

| Python `webai-gateway` | TypeScript gateway now |
|---|---|
| `./webai serve` / FastAPI | `bun start` (Hono) |
| `./webai login <site>` plain Chrome | `bun run login <provider>` (Playwright-driven Chrome; plain-Chrome cookies cannot be read by Playwright) |
| `./webai check` / `doctor` | `bun run check` / `bun run doctor` |
| `./webai keygen`, `config/api_key` mode 600 | `bun run keygen`, `API_KEY_FILE` |
| `webai/<site>` model ids | accepted as a prefix (`webai/gemini`, `webai/claude`, ...) |
| Typed errors (`needs_login`, `needs_human`, `rate_limited`, `queue_full`, `response_timeout`, `adapter_error`) | same codes in `src/errors.ts`, OpenAI-shaped with `site` |
| Per-site FIFO queue, `min_delay_s`, `max_queue` | `src/runner.ts`, `minDelayMs`/`maxQueue` per site |
| `SELECTORS` block per adapter + yaml overrides | selector groups per provider + `gateway.config.json` overrides |
| Login-wall / captcha / limit detection | `src/browser/web-ai.ts` (`ensureReady`, `checkHuman`, `limitMessage`) |
| Debug artifacts + `/debug/*` endpoints | `src/browser/debug.ts`, `/debug/sites`, `/debug/:site/{check,selectors,capture,release}` |
| DOM-observed incremental streaming | same behavior, SSE deltas as the page grows |
| Stop button on cancel | same |
| `usage` chars/4 estimate | same |
| Fresh chat per request | same |
| Per-site headless override | `sites.<id>.headless` in `gateway.config.json` |
| pytest suite | `bun test` |

The Python adapters did not support Copilot/M365/perplexity/Devin, and the TypeScript side keeps its markdown extraction and composer capping, which are not present in the Python version.

## Running it anyway

It is untested here and requires a separate Python virtualenv (`requirements.txt`, Playwright). Nothing in the current setup depends on it:

```bash
cd deprecated/webai-gateway
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
./webai serve
```

Expect broken selectors and stale docs; prefer the root project.
