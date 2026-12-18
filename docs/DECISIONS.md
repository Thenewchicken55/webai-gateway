# Decisions

Lightweight records of choices that are easy to undo accidentally. Each entry
states the decision, why, and what it costs.

## D1 — TypeScript gateway survives; the Python gateway is a snapshot

The Python `webai-gateway` was copied to `deprecated/webai-gateway/` and the
TypeScript project kept the name, providers and feature set. The Python tree is
reference only; nothing imports it.

**Why:** one maintained gateway, existing Copilot/M365 providers kept, Python's
queues/errors/selectors ported. **Cost:** duplicated code in the repo; remove
the snapshot when it stops being useful.

## D2 — Bun is the runtime; scripts never rely on Node

Scripts call `bun src/index.ts` and `bun node_modules/typescript/bin/tsc`
directly. Homebrew Node on this machine is broken (simdjson mismatch); mise
Node works but is not the chosen runtime.

**Why:** reproducibility and no Node/Bun split. **Cost:** contributors need
Bun; some ecosystem tools that shell out to `node` can hit the broken install.

## D3 — Auth is opt-in and the default bind is localhost

`API_KEY` or an explicit `API_KEY_FILE` enables bearer auth; otherwise requests
are open on `127.0.0.1`. Placeholder API keys from clients keep working. An
explicit `API_KEY_FILE` that is missing or empty fails closed: `serve` refuses
to start and `/v1`/`/debug` answer 503 `auth_misconfigured`, because the
operator asked for auth.

**Why:** it is a local tool; forcing keys breaks existing client configs.
**Cost:** `/debug/*` (including conversation ids) is open when no key is set.
Never bind to `0.0.0.0` without setting a key.

## D4 — Typed errors instead of generic failures

Every failure maps to a status, code, type and optional site
(`src/errors.ts`). Login walls, bot checks, limits, timeouts, selector drift and
queue pressure are distinguishable.

**Why:** clients and the operator need different reactions; silent retries hide
account problems. **Cost:** new failure modes need a deliberate error choice.

## D5 — No challenges, no stealth, no pooling, no evasion

The gateway stops with `needs_human`/`needs_login` and tells the operator what
to do. It does not solve captchas, spoof fingerprints, rotate accounts or retry
around rate limits.

**Why:** personal, honest use of your own accounts. **Cost:** some sites cannot
be automated at all; that is accepted.

## D6 — One persistent browser profile per provider and account

Profiles live in `playwright-profile/<provider>` (default) or
`<provider>@<profile>`; contexts are keyed `provider::profile`. Login opens a
Playwright-driven Chrome window on the same directory with its automation flag
removed.

**Why:** account isolation, per-site headless, parallel providers, multiple
accounts. **Cost:** one-time re-login per provider; profiles share the
per-provider queue.

## D7 — Serialize per provider

`ProviderRunner` runs one generation at a time per provider with `minDelayMs`,
a `maxQueue` cap and `queue_full`. Profiles share the queue.

**Why:** one chat UI cannot reliably process parallel prompts, and hammering a
site is both impolite and counterproductive. **Cost:** throughput is one
request per provider per delay; long generations block that site.

## D8 — Fresh chat by default, conversation affinity by header

Without `x-conversation-id`/`conversation_id`, every request opens a fresh chat
and flattens the history under `COMPOSER_MAX_CHARS`, preserving system
instructions. With an id, the first turn sends the full history and later turns
send only the newest user message; failures reset the page.

**Why:** web UIs do not accept an entire agentic payload reliably, and clients
that resend history would otherwise duplicate it. **Cost:** page lifecycle,
TTL/LRU and reset behavior; tool-role messages are not replayed.

## D9 — Tool calling is rejected by default, emulated only on request

`tools`/`functions` → `400 unsupported_feature` unless `TOOL_EMULATION=true`,
which prepends a JSON instruction, accepts one non-streaming tool call and
returns `tool_calls`.

**Why:** there is no real tool API and silently returning prose misleads
agents. **Cost:** emulation is prompt-based, one turn, without schema
validation; streaming and conversation ids are rejected.

## D10 — Markdown extraction runs in the page, compiled with `new Function`

`extract-markdown.page.js` is read and compiled at module load; the probe and
body-tail functions use the same trick.

**Why:** Bun rewrites named functions to call `__name`, which does not exist in
the page; semantic tags are needed for code fences, tables and lists.
**Cost:** page code is a string file, not typechecked; keep it plain JS.

## D11 — Config is env + hot-reloaded JSON overrides

Env holds process-wide settings; `gateway.config.json` holds per-site settings
and selector overrides, re-read when its mtime changes. Runners are created
lazily so `enabled` changes take effect.

**Why:** selector fixes should not require a restart. **Cost:** invalid JSON
clears overrides for that request cycle; browser-level settings (headless) only
apply on the next launch.

## D12 — Logs are JSON without content; artifacts are local

Every request logs ids, timings, status and codes; message text and cookies are
never logged. Failures write screenshots/DOM/meta under `debug/`.

**Why:** logs get shared; screenshots stay on the machine. **Cost:** debugging
content requires the artifacts, which can contain conversation data (ignored and
mode 700).

## D13 — Mock-page tests instead of live accounts

`test/fixtures/mock-chat.html` exercises the real adapter with deterministic
modes; browser tests skip without a browser. Tooling: `node:test`,
`assert/strict`, Biome, coverage script.

**Why:** CI cannot sign in to ten providers, and timing bugs are reproducible
with a controlled stream. **Cost:** real selectors remain unverified until a
human runs them.

## D14 — Stream only text that cannot move; fail loudly when it does

SSE deltas are append-only, but markdown rebuilt from the DOM is not: closing
`**`, backticks, link brackets and code fences move as text arrives. Each
snapshot is cut back to `stableStreamPrefix` (the last word is held while the
text ends in such a marker), and the held part is sent when the reply is
final. If the page still rewrote already-sent text, the stream ends with a
`stream_rewritten` error event instead of a silently different answer.

**Why:** a wrong-but-complete-looking stream is worse than an error. **Cost:**
the last formatted word arrives a little later; whole-answer replacement
cannot be streamed and needs `"stream": false`.

## D15 — Debug operations take the provider's queue slot

`check`, `selectors`, `capture`, `release` and conversation reset run through
`ProviderRunner.exclusive`, the same serial queue as completions. They refuse
to start while a completion runs or waits, and completions sent while they run
wait behind them.

**Why:** they navigate or close the shared page; a busy flag alone let a
completion start mid-check. **Cost:** a debug call during traffic gets
`400 site is busy` and must be retried.

## D16 — Bun.serve, no Node HTTP adapter, no auto-install

**Decision:** the server listens with `Bun.serve` (`src/server/listen.ts`,
`idleTimeout: 0` so long silent turns are not cut). `@hono/node-server` was
removed. `bunfig.toml` sets `install.auto = "disable"` and preloads
`scripts/preflight.ts`.

**Why:** Bun is the runtime (D2), so the Node adapter added a dependency and
nothing else. On a checkout without `node_modules`, Bun's auto-install pulled
`@hono/node-server@2.1.11`, ignoring the lockfile, and `bun start` crashed with
`Cannot find module 'hono/ws'`. **Cost:** `src/index.ts serve` no longer runs
under Node; it never did per D2.

## D17 — Login runs through Playwright, not plain Chrome

A plain `chrome --user-data-dir` window writes cookies encrypted with the OS
keychain, and Playwright cannot decrypt them. This was reproduced on macOS:
Chrome stored the cookie in its database and Playwright read none from the same
profile, while Playwright-written cookies survived a relaunch. Every login
looked signed out. Login now launches a Playwright persistent context with
`--enable-automation` removed, keeps the window open until the user presses
Enter, verifies the page in that same context, and then closes it.

**Why:** a session is only useful if the browser that serves requests can read
it. **Cost:** sign-in sees a Playwright-driven window; removing the automation
flag reduces obvious detection but does not guarantee every challenge passes.
Manual challenge solving remains the fallback.

## D18 — Model labels match exactly, diagnostics take a profile

`sites.<id>.model` now selects the option whose visible label equals the
configured text (whitespace collapsed). Playwright's `hasText` is a substring
match, so "Sonnet 4.5" could click "Sonnet 4.5 Pro" when it was listed first. A
unique substring match is still accepted for decorated labels, but only once the
picker's visible labels have stopped changing for a short settle window: menus
render in stages, and "Deep Pro" can appear a beat before "Deep". Two or more
matches fail with `adapter_error` listing the choices instead of guessing.
`check`, `doctor` and the page-touching debug routes accept `--profile` /
`?profile=` (or `x-profile`), so a second account can be probed, captured and
released on its own; `release` without a profile keeps freeing all accounts.

**Why:** picking the wrong model silently changes answers, and diagnosing only
the default account was a documented dead end. **Cost:** an option whose label
is a strict prefix of another needs its exact text configured, and a fuzzy match
waits out the settle window (well under a second) before it is clicked.


## D19 — `auto` spreads requests and fails over before the first token

Free web UIs are limited per account and per day, and every limit used to reach
the client as a `429`. `model: "auto"` now plans an attempt order across every
enabled provider (configurable with `router.order`), and the chat route retries
a typed failure that another site can plausibly fix (`rate_limited`,
`queue_full`, `needs_login`, `needs_human`, `site_disabled`, `adapter_error`,
`response_timeout`) on the next provider. A failed site is skipped for a
cooldown; the site that answered a conversation is remembered, so later turns
stay there. The next provider starts a fresh chat and receives the full
flattened history, which is the context handoff. Streaming only fails over
before the first delta: after that the client already has text and swapping
sites would splice two answers, so `stream_rewritten` stays terminal.

**Why:** the point of an account-free gateway is aggregate capacity; a per-site
limit should cost a hop, not a failed request. **Cost:** an answer can come from
a site the client did not name, which is why every response carries
`x-webai-provider` and the log line records `auto` and the answering site.
