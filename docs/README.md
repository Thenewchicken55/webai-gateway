# Documentation

This folder is the handoff pack for the next agent (or human) working on
**webai-gateway**. Start here, then follow the reading order below.

## Read in this order

1. [`../README.md`](../README.md) — what the project is, install, quick start.
2. [`ARCHITECTURE.md`](ARCHITECTURE.md) — request flow, modules, data layout, invariants.
3. [`CONVENTIONS.md`](CONVENTIONS.md) — how to change the code without breaking it.
4. [`TESTING.md`](TESTING.md) — what the suites cover and how to add tests.
5. [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) — verified gaps and their workarounds.
6. [`TODOS.md`](TODOS.md) — prioritized backlog.
7. [`DECISIONS.md`](DECISIONS.md) — why the current shape exists.

Task guides:

- [`GETTING_STARTED.md`](GETTING_STARTED.md) — first login, first request, troubleshooting.
- [`SELECTORS.md`](SELECTORS.md) — fixing a provider whose UI changed.
- [`OPENCODE.md`](OPENCODE.md) — pointing OpenCode at the gateway.

## Status

Version `0.5.0`. Milestones 1–4 are implemented and tested against a mock chat
page: typed errors, queues, profiles, conversations, model picker, tool
emulation, logging/shutdown, debug artifacts, CLI, Biome. Copilot now follows
Microsoft's move to `copilot.com`, and `login` verifies the saved session
instead of assuming the window closed successfully. `0.5.0` adds the
account-free providers (Qwen, Z.ai, Kimi, Brave Ask, Duck.ai, Proton Lumo,
Google AI Mode), config-file custom providers, the `auto` model with
cross-provider failover and conversation handoff, image/file uploads, and the
`streamFinal` mode for sites that re-render as they stream. The Python gateway lives
under [`../deprecated/webai-gateway/`](../deprecated/webai-gateway/) and is not
maintained.

The one thing **not** verified is a real signed-in provider: selectors,
streaming and login detection are best-effort until someone runs
`bun run login <provider>` and tries a request.

## This machine

- Runtime is **Bun** (`bun --version` → 1.4.x). Homebrew's Node is broken here
  (`libsimdjson.33.dylib` missing while simdjson ships `.34`); a working Node
  comes from mise (`26.4.0`). All npm scripts call Bun directly, so do not
  replace them with `bunx tsc`/`bunx tsx` — those may pick the broken Node.
- System Chrome is used for automation. Playwright's bundled Chromium may not
  be installed for this macOS; browser tests skip when neither is available.
- There is **no git remote**. Nothing is pushed and CI runs only after a push.
- `gateway.config.json` and `.env` are git-ignored; `debug/` and
  `playwright-profile/` contain account/conversation data and are ignored too.

## Fast path

```bash
bun install
bun run typecheck
bun run lint
bun run test                 # browser tests skip without Chrome
bun start                    # http://127.0.0.1:8787
bun run login copilot        # sign in; add a profile name for a 2nd account
```

## Layout

| Path | What lives there |
|---|---|
| `src/index.ts` | CLI: serve, login, check, doctor, models, keygen, version/help |
| `src/config.ts` | env config, `gateway.config.json` overrides + hot reload |
| `src/providers.ts` | provider table, selector groups, aliases, hosts |
| `src/browser/` | persistent browsers, adapter, markdown extractor, artifacts |
| `src/server/` | Hono app, chat handler, SSE, debug endpoints |
| `src/runner.ts` | per-provider queue, delay, history |
| `src/conversations.ts` | page-per-conversation sessions |
| `src/tools.ts` | opt-in tool-call emulation |
| `test/` | unit + mock-page browser tests and the fixture |
| `docs/` | this pack |
