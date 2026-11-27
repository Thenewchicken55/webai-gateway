# Testing

## Commands

```bash
bun run typecheck       # src + test, strict
bun run lint            # Biome check
bun run test            # LOG_LEVEL=silent, 120 s browser timeout
bun run test:coverage   # same plus Bun coverage
bun test test/routes.test.ts          # one file
bun run e2e:mock        # real server + mock page over HTTP (needs Chromium)
bun run smoke copilot   # live check against your signed-in account (manual)
```

`bun run test` runs every suite. Browser suites skip themselves when neither
system Chrome nor Playwright's Chromium is present, so CI without a browser is
still green.

## Suites

| File | Covers | Needs browser |
|---|---|---|
| `test/routes.test.ts` | health/models, validation, tool rejection, request ids, auth required/misconfigured, debug busy during a completion (injected `complete`) | no |
| `test/providers.test.ts` | aliases, `webai/` prefix, selector groups | no |
| `test/config.test.ts` | safe defaults, per-site settings, `sites.<id>.model` from `CONFIG_FILE`, auth resolution, `serve` refusing a missing key file | no |
| `test/prompt.test.ts` | flattening, system preservation, truncation | no |
| `test/queue.test.ts` | serial queue ordering/failure | no |
| `test/runner.test.ts` | one-at-a-time, queue_full, min delay, history, `exclusive` debug operations | no |
| `test/conversations.test.ts` | id sanitizing, key separation by provider/profile | no |
| `test/browser.test.ts` | request counters, profile sanitizing/directories | no |
| `test/tools.test.ts` | tool normalization, instruction, reply parsing | no |
| `test/adapters.test.ts` | full adapter against the fixture: streaming, rewrite, markdown re-render while streaming, `stream_rewritten`, config→picker, model picker, conversation turns, login wall, challenge, limit, timeout, artifacts | yes |
| `test/markdown.test.ts` | headings, lists, quotes, tables, fences; `stableStreamPrefix` (pure) | partly |

## The mock page

`test/fixtures/mock-chat.html` serves one page with a `mode` query parameter:

| Mode | Behavior |
|---|---|
| `stream` (default) | three chunks, one per second, stop button visible until done |
| `instant` | full reply immediately, no stop button |
| `rewrite` | partial text, then markdown HTML rewrite |
| `markup` | bold and a code block re-rendered as they grow (`**wor**` → `**world**`) |
| `replace` | a draft replaced by a different answer |
| `model` | replies with the selected model (`model:Deep`) |
| `wall` | signed-out UI |
| `challenge` | bot-check marker |
| `limit` | usage-limit banner |
| `silent` | never replies |

It also has a model picker (`#models-button`, `.option`) and records the
selected model in `#selected-model`.

`test/adapters.test.ts` launches one persistent context in a temp profile,
points a `Bun.serve` instance at the fixture, and drives the real adapter. It
declares the minimal Bun type it needs, because the project does not depend on
`bun-types`.

## End-to-end over HTTP

`scripts/e2e-mock.ts` (`bun run e2e:mock`) serves the fixture, starts
`scripts/serve-mock.ts` (which only points `copilot` at the fixture and then runs
`src/index.ts serve`) with a temp profile and config, and checks the API the way
a client does. It restarts the server for auth off, `API_KEY`, `API_KEY_FILE`
and a missing key file. It is not part of `bun run test`.

## CI

`.github/workflows/ci.yml` has two jobs:

1. `unit` — install (frozen), typecheck, lint, full `bun run test`. Browser
   suites skip on the runner.
2. `browser` — install Playwright Chromium with deps, then run
   `test/adapters.test.ts` and `test/markdown.test.ts` explicitly.

`fresh-install` is what an end user does: an empty Bun cache, `bun start`
before installing (must say `bun install`), a plain `bun install` (lockfile
not frozen), `bun start` answering `/health` and `/v1/models`, then
`bun run e2e:mock`. It runs on ubuntu-latest and macos-latest with Bun 1.4.0
and latest.

## Adding a test

- Pure helper → new `test/<area>.test.ts`, `node:test`, `assert/strict`.
- HTTP behavior → `createApp().request(...)` in `test/routes.test.ts`. Provider
  calls never reach a browser in those tests because they fail validation or
  tools/limits first; do not add tests that would launch Chrome there.
- Adapter behavior → add a mode to the fixture and a block in
  `test/adapters.test.ts`, keeping timing deterministic:
  - space chunks beyond a slow poll (currently 1 s),
  - use `instant` where completion comes from the settle window,
  - never assert a fixed number of deltas without controlling the stream.
- Configuration that must be read at import time (like `TOOL_EMULATION`) is
  awkward to toggle in-process; prefer unit testing the helper over
  re-importing modules.

## Troubleshooting

- **Browser suites time out on a loaded machine.** Chromium launch and
  `context.close()` can take tens of seconds under heavy load; the suite is
  capped at 120 s. Re-run when the machine is quieter.
- **`ReferenceError: __name is not defined`** means page code was passed
  through Bun's transpiler. Keep page functions in plain `.js` strings compiled
  with `new Function`.
- **No browser found.** Install Chrome/Chromium or
  `bun run install-browser`; set `BROWSER_EXECUTABLE_PATH` if needed.
