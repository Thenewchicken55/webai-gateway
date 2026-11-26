# TODOs

Prioritized backlog for the next agent. Each item names the likely files. Keep
this list honest: move finished items into the commit message and delete them
here; add new gaps from `KNOWN_ISSUES.md` when they get a decision.

## P0 — validate against reality

- [ ] Run `bun run smoke <provider>` on one signed-in provider and record the
      result (and any `stream_rewritten` or selector drift) here.
- [ ] Sign in to each provider and run `bun run check <provider>` plus one real
      request. Record which selectors drift in `docs/SELECTORS.md` and fix
      defaults in `src/providers.ts` (`login`, `doctor`).
- [ ] Run `MAX_REQUESTS_PER_BROWSER=3` through a few requests and confirm
      recycle + relaunch, including a conversation page
      (`src/browser/browser.ts`, `src/browser/web-ai.ts`).
- [ ] End-to-end conversation affinity over HTTP: two turns with
      `x-conversation-id` against a controllable page, asserting the second
      prompt is only the newest message and the transcript has two turns.
      Needs a test-only provider URL override or a local provider fixture
      (`src/server/routes.ts`, `test/`).
- [ ] Add profile plumbing to `check`/`doctor` and debug endpoints
      (`--profile`, `?profile=`), then test artifacts from a non-default
      account.

## P1 — close the sharp edges

- [ ] Exact model matching (`getByText(..., { exact: true })` or a dedicated
      selector), with a test for overlapping names
      (`src/browser/web-ai.ts`).
- [ ] Decide how conversations handle `role: tool` results: replay as text,
      reject with a typed error, or document client-side responsibility
      (`src/browser/web-ai.ts`, `src/conversations.ts`).
- [ ] Route tests for conversation headers, profile sanitizing, and tool
      emulation. `createApp()` currently constructs runners internally; add an
      injectable runner factory to stub completion
      (`src/server/routes.ts`, `test/routes.test.ts`).
- [ ] Conversation TTL/LRU stress test with fake pages or a mocked browser
      module (`src/conversations.ts`).
- [ ] Add a `/metrics` view (requests, errors by code, latency, queue depth) or
      document that `/debug/sites` + logs are the metrics surface
      (`src/server/routes.ts`, `src/runner.ts`).
- [ ] Log redaction test: assert no message content appears in `logEvent`
      calls for a chat request (`src/server/routes.ts`, `src/log.ts`).

## P2 — polish

- [ ] Validate emulated tool arguments against the declared JSON schema and
      return a typed error when they do not match (`src/tools.ts`).
- [ ] Streaming tool emulation: buffer the reply then emit `tool_calls`, or keep
      the explicit rejection and document it in the README (already noted in
      known issues).
- [ ] Coverage thresholds and a CI `--coverage` artifact; today coverage only
      reports (`package.json`, `.github/workflows/ci.yml`).
- [ ] Expand default selectors using real artifacts; add per-provider notes to
      `docs/SELECTORS.md`.
- [ ] Consider a request timeout separate from `maxResponseMs` for the
      `sendPrompt` fill path (currently the global timeout).
- [ ] Decide whether `/health` should report queue depth and open browsers.
- [ ] Clean up or remove `deprecated/webai-gateway/` once nobody needs the
      reference snapshot.

## Explicitly not planned

- Captcha solving, stealth/fingerprint spoofing, account pooling, rate-limit
  evasion. These are out of scope by design (see `CONVENTIONS.md`).
- Parallel requests to one provider. The queue is deliberate; pages could
  technically run in parallel, but the target sites and the politeness contract
  say no.
- A hosted/multi-tenant deployment. This is a local gateway for your own
  accounts; never expose it to an untrusted network without auth and limits.
