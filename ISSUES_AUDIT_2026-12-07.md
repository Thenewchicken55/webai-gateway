# Copilot Proxy — Audit & Improvement Plan (2026-12-07)

## Scope
Quick local audit of `Thenewchicken55/webai-gateway` local folder named `copilot proxy` (Bun/TS OpenAI-compatible gateway for Copilot/web UIs). Automated subagent audit hit usage limit; this is a targeted manual pass. No code changes made.

## Baseline
- Stack: Bun + TypeScript, Hono, Playwright, Zod.
- Key scripts: `start/login/check/doctor/models`, `typecheck`, `test`, `e2e:mock`, `smoke`, `lint/format` (Biome).
- Rich docs already present (`docs/`, README, selector cookbook, testing/ops docs).
- Remote branches `origin/fix/harden-auth-model-debug-streaming` and `origin/merge/typescript-gateway` are already ancestors of `origin/main` (no merge/PR needed).

## Risks / improvement areas (targeted)
- [ ] **Auth/session safety**: ensure API key/token files are mode-restricted, never logged, and fail closed when misconfigured.
- [ ] **Selector drift / site brittleness**: keep per-provider selector overrides and doctor/debug capture workflow current; add smoke checks for login wall/challenge false positives.
- [ ] **Streaming/cancel correctness**: verify client disconnect cancels queued/running work where appropriate and does not leak browser pages.
- [ ] **Tool emulation boundaries**: keep tool emulation opt-in and clearly documented as prompt-based/non-streaming best-effort.
- [ ] **Debug endpoint safety**: debug endpoints should remain localhost/auth-gated; avoid exposing sensitive profile/cookie data.
- [ ] **Repo hygiene**: local `node_modules/` and `playwright-profile/` exist; ensure ignored and never committed.

## Testing / CI
- [ ] Run/maintain `bun run typecheck`, `bun run lint`, `bun run test` in CI.
- [ ] Add mock e2e coverage for streaming, cancellation, login wall, queue-full/rate-limit, and tool-emulation cases.
- [ ] Add provider doctor smoke workflow (manual/scheduled, non-destructive) with artifact capture.

## Similar repos / patterns to study
- OpenAI-compatible local gateways/proxies (request/stream contract tests).
- Playwright automation harnesses with selector override/debug artifact patterns.
- `webai-gateway` (Python predecessor in same workspace) for typed error/queue semantics parity.

## Suggested agent skills/tooling
- “Provider selector doctor” skill (login/check/capture/selector override update).
- “OpenAI API contract regression” skill (streaming/tool-calls/errors).
- “Safe browser automation” skill (no captcha bypass, auth-gated debug, profile hygiene).

## Implementation plan
1. Add/verify CI for typecheck+lint+test and mock e2e.
2. Audit streaming disconnect/cancel and queue behavior with tests.
3. Run doctor checks for enabled providers and refresh selectors/docs.
4. Add release/versioning and security checklist for local profile/key handling.
