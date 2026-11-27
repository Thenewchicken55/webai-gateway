# Known issues

Verified gaps as of `0.4.1`. Each item says what is wrong, the impact, and the
workaround or next step. Nothing here is a security bypass; the hard limits in
`CONVENTIONS.md` still apply.

## Verification gaps

### Live providers are untested
All selector work is validated against `test/fixtures/mock-chat.html`; no real
account was used. Selectors, login detection, streaming and the model picker
for the ten providers are best-effort.

- Impact: first real use may produce `adapter_error`, `needs_login` or long
  timeouts.
- Workaround: `bun run login <provider>`, then `bun run doctor <provider>` and a
  request. Fix selectors via `gateway.config.json`; see `SELECTORS.md`.

### Browser recycling is only unit-tested
Counters and the recycle path are tested, but a real profile has not been
observed being closed and relaunched under load at the request limit.

- Impact: a bug in recycling would show up as slow first requests or a closed
  browser mid-conversation.
- Workaround: set `MAX_REQUESTS_PER_BROWSER` low and watch `/debug/sites`.

## Site changes

### Copilot moved to copilot.com
Microsoft 301-redirects `copilot.microsoft.com` to `copilot.com`, and the
session cookie is set on the new host. Chat and login both use `copilot.com`
now, and `login` verifies the session before reporting success. A profile signed in
before the move still holds only the old host's cookies, so it shows a sign-in
page; sign in once more through `bun run login copilot`. The legacy host stays
in `hostSuffixes` only so the redirect itself is not mistaken for a foreign
host.

## Features with sharp edges

### Profiles are not available to diagnostics
`check`, `doctor`, the debug endpoints and `/debug/sites` all use the default
profile. Chat requests can use `x-profile`; artifacts and release are
profile-aware only from the chat path.

- Impact: cannot probe or capture a second account via the CLI/debug routes.
- Next step: add `--profile` / `?profile=` plumbing to those calls.

### Conversations ignore tool-role messages after the first turn
Continuing a conversation sends only the newest user message, so a `role: tool`
result included in the request is not replayed. Tool emulation combined with a
conversation id is rejected (`unsupported_feature`) rather than silently losing
the tool catalog.

- Impact: native tool/result flows cannot use conversation affinity.
- Next step: decide whether to replay tool results as user-visible text or keep
  conversations tool-free.

### Model matching is a substring
`sites.<id>.model` uses Playwright `hasText`, so "Sonnet 4.5" can match
"Sonnet 4.5 Pro" if it appears first.

- Workaround: use a more specific option label or a site-specific selector that
  isolates the exact option.
- Next step: exact text match or `data-model` attributes per site.

### Tool emulation is one turn and prompt-based
`TOOL_EMULATION=true` asks the model for a JSON tool call and translates it.
There is no schema validation of arguments, no multi-turn tool loop, and no
streaming support (`stream` + tools is rejected). A chatty model may return
prose instead of JSON; that becomes ordinary content.

- Impact: usable for simple one-shot tool proposals, not for agent loops.
- Next step: validate arguments against the declared schema and document the
  limit; multi-turn belongs to the client.

## Behavior worth knowing

### Client aborts return a 504 if anyone reads it
A non-streaming request aborted by the client maps to
`504 provider_timeout`. The response is normally unread.

### Invalid `gateway.config.json` clears overrides
On reload, an unparsable file logs a warning and replaces overrides with `{}`,
so sites fall back to defaults until fixed. The cache is cleared on purpose;
restore valid JSON and the next request picks it up.

### Headless changes need a relaunch
Per-site `headless` is read when a browser launches. Editing it while a context
is open applies only after that browser is recycled or released.

### Profiles share the provider queue
Two accounts on one site still serialize behind the same `minDelayMs` and
`maxQueue`. This is deliberate (per-site politeness), not a bug.

### Conversation lifecycle is time-based
Idle conversation pages close after `CONVERSATION_TTL_MS` (30 min) and the LRU
cap is `MAX_CONVERSATIONS` (8). A page whose browser was recycled is detected
as closed and the next turn starts fresh with the full history. TTL/LRU behavior
has unit coverage but no stress test.

### Debug data is sensitive
`debug/` may contain conversation text and account UI. It is local and
git-ignored. `/debug/conversations` lists conversation ids; it is protected by
the API key only when `API_KEY` or `API_KEY_FILE` is set (auth is opt-in, localhost by default).

### Streaming holds back the last formatted word
While a reply ends in a markdown closing marker (`**`, `` ` ``, `)`, `|`, a code
fence), its last word is held until plain text follows or the reply finishes.
If a site replaces text that was already streamed (a draft swapped for a new
answer, a late code-language label), the stream ends with `stream_rewritten`.

- Workaround: `"stream": false` always returns the final page text.
- Next step: watch live providers for `stream_rewritten` in logs.

### SSE errors arrive as data
If a provider fails after headers are sent, the error is emitted as a final
`data: {"error":…}` event. Some clients ignore it and only see the stream end.

## Environment issues

### `Cannot find module 'hono/ws'` (fixed)

Seen on a checkout with no `node_modules`: Bun 1.4.0's run-time auto-install
ignored `bun.lock` and the `^1.13.7` range, fetched `@hono/node-server@2.1.11`
into `~/.bun/install/cache`, and that build could not resolve `hono/ws` from
the cache. Reproduced on the base branch and the PR branch. Fixes: the
gateway now serves with `Bun.serve` (`src/server/listen.ts`), so
`@hono/node-server` is gone; `bunfig.toml` disables auto-install and preloads
`scripts/preflight.ts`, which says `bun install` when dependencies are
missing; CI's `fresh-install` job runs a plain `bun install` with an empty
cache on Linux and macOS, Bun 1.4.0 and latest.

### Homebrew Node is broken
`node` fails with a missing `libsimdjson.33.dylib` while installed simdjson
provides `.34`. Use Bun for everything (scripts already do). A working Node is
available from mise if a tool truly needs it.

### Playwright's Chromium may be absent
On this macOS, the bundled Chromium download can be unavailable; tests and the
server use system Chrome. Browser tests skip when neither is present.

### No git remote
Commits are local; CI runs only after pushing. Do not assume a remote exists.
