# Conventions

## Tooling

- **Bun runs everything.** `package.json` scripts call `bun src/index.ts …` and
  `bun node_modules/typescript/bin/tsc --noEmit`. Do not switch them to
  `bunx tsc`/`tsx` on this machine: Homebrew Node is broken and bunx may use it.
- **TypeScript is strict**, ESM with `NodeNext`. Relative imports end in `.js`
  even though the source is `.ts`.
- **Biome** formats and lints (`bun run lint`, `bun run format`). Settings:
  single quotes, 2 spaces, 120 columns, recommended rules, `noNonNullAssertion`
  off. Tests are typechecked too (`tsconfig.json` includes `test/**/*.ts`).
- **No new dependency without a reason.** Playwright, Hono, zod and Biome
  cover the current needs. Keep `bun.lock` updated; CI installs with
  `--frozen-lockfile`.

## Code shape

- Keep page interaction inside `src/browser/web-ai.ts`; routes stay HTTP-only.
- Use typed errors from `src/errors.ts`. Add a subclass only when a client
  should behave differently; set status, code, type and site.
- Every error message names the site and, where useful, the next action
  (`bun run login …`, "update selectors", "wait and try again").
- Never log prompt or reply content. `src/log.ts` is for ids, timings, codes,
  counts and paths only. Debug artifacts are the only place message content may
  land, and they stay local and git-ignored.
- Prefer small pure helpers for anything time-dependent or regex-based so it can
  be unit-tested without a browser.
- Cancellation: routes build one `AbortController`, pass its signal through the
  runner, and `streamReply` clicks stop before throwing `Cancelled`.

## Adding configuration

Environment variable:

1. Parse it in `src/config.ts` with `positiveInt`/`bool` and a safe default.
2. Document it in `.env.example`, `README.md` and `docs/GETTING_STARTED.md`.
3. Log or expose it only if it helps debugging.

Per-site setting (`gateway.config.json`):

1. Add the field to `ProviderSettings`.
2. Add its default in `providerConfig()`.
3. Document it in the README config example and `docs/SELECTORS.md` if timing
   or selector related.

Selector group:

1. Add the name to `ProviderSelectorGroup` in `src/providers.ts`.
2. Add an empty default in `define()`.
3. Add it to the test helper in `test/adapters.test.ts`.
4. Mention it in `README.md` and `docs/SELECTORS.md`.

## Adapter rules

- Selector lists are **alternatives**, ordered by preference; keep old entries
  when adding a new one.
- Detect "done" only from the stop button plus a grace period, or from the
  settle window when there is no stop selector. Do not add fixed sleeps as
  completion logic.
- A login wall, challenge or limit is a typed terminal error — never retry,
  solve, or disguise the browser.
- Preserve the `new Function` compilation of `extract-markdown.page.js` and the
  page-side probe/dom functions. Bun's transpiler rewrites named functions to
  call a `__name` helper that does not exist in the page.
- Conversation pages are reserved (`reservePage`) and released on close/evict.
  Any new long-lived page must do the same or the shared-page cleanup will
  close it.
- Browser counters and artifacts must take the `profile`; do not silently fall
  back to the default account.

## Tests

- `node:test` + `node:assert/strict`, files `test/*.test.ts`.
- Pure logic gets a unit test. Browser behavior goes in
  `test/adapters.test.ts` against `test/fixtures/mock-chat.html` and must skip
  when no browser is available.
- New HTTP behavior without a browser dependency belongs in
  `test/routes.test.ts`; `createApp()` does not need a server.
- Time-sensitive assertions must be deterministic at the fixture level (chunk
  spacing, instant mode), not tuned to the machine's speed.
- No live provider calls in tests.

## Safety and privacy

- Never add captcha solving, Cloudflare bypasses, stealth plugins, fingerprint
  spoofing, account pools or rate-limit evasion. These are hard limits.
- Do not make auth mandatory by default; localhost and no key is the chosen
  default, documented in the README.
- Do not print API keys or cookies. `bun run keygen` writes the file and only
  reports its path.
- Keep `debug/`, profiles and `.env` out of git.

## Commits and docs

- Commit in coherent chunks; messages explain the why, not a file list.
- Update the matching doc when behavior changes:
  - public behavior/config → `README.md`, `docs/GETTING_STARTED.md`
  - selectors/timing → `docs/SELECTORS.md`, `docs/KNOWN_ISSUES.md`
  - new gaps or deferred work → `docs/KNOWN_ISSUES.md`, `docs/TODOS.md`
  - design choices → `docs/DECISIONS.md`
- Do not commit generated artifacts, profiles, keys or logs.
