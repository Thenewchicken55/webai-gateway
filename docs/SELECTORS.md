# Selector cookbook

Every provider is described by CSS selector groups. When a site changes its
DOM, the gateway either reports `adapter_error` / `needs_login` or waits until
`readyTimeoutMs` and times out. This page is the shortest path from "it broke"
to a working override.

## Groups

| Group | What it should match |
|---|---|
| `input` | The message composer (`textarea`, `[contenteditable="true"]`). |
| `send` | The send button. If missing, the adapter presses Enter. |
| `stop` | The stop/cancel button shown while a reply is streaming. Drives completion detection. Leave empty only if the site has none; the adapter then waits for the text to settle. |
| `assistant` | Reply containers; the **last** match is the current answer. |
| `loggedOut` | A visible sign-in prompt or login button. |
| `loggedIn` | Proof of a session (avatar, composer shell). Optional: a usable composer wins after 4 s. |
| `humanChallenge` | Captcha/Cloudflare/block markers. Defaults are generic; override to add site-specific ones. |
| `errorBanner` | Visible limit/error banners. |
| `modelOpen` | Optional button that opens the model picker. |
| `model` | Optional model options; `sites.<id>.model` picks one by visible text. |
| `fileInput` | An `<input type="file">` (hidden is fine) used for image/file uploads. Defaults to any `input[type="file"]`. |

Timing settings per site: `uploadTimeoutMs` (default 60000) bounds the wait
after `setInputFiles` until the page stops reporting upload progress and the
send button is enabled; a site that never settles fails with
`adapter_error` instead of sending into a half-received file.

Each group is an array of alternatives: the first match that exists is used, so
several historical selectors can stay listed.

## Find the new selector

1. Run `bun run login <provider>` and sign in.
2. Run `bun run doctor <provider>`; `meta.json` and `dom.html` under `debug/`
   show the rendered DOM at the failure point.
3. In Chrome DevTools, right-click the element → Copy → Copy selector, then
   generalize it: prefer stable `data-testid`, `aria-label`, `role` and
   contenteditable hooks over generated class names.
4. Put the override in `gateway.config.json` and retry; it is re-read on change.

```json
{
  "sites": {
    "claude": {
      "selectors": {
        "input": ["div[contenteditable=\"true\"][data-placeholder]"],
        "send": ["button[aria-label*=\"Send\" i]"],
        "modelOpen": ["button[aria-label*=\"model\" i]"],
        "model": ["[role=\"menuitem\"]"]
      },
      "model": "Sonnet 4.5"
    }
  }
}
```

## Debug endpoints

```bash
curl http://127.0.0.1:8787/debug/sites
curl -X POST http://127.0.0.1:8787/debug/claude/check
curl http://127.0.0.1:8787/debug/claude/selectors   # count + visible per selector
curl -X POST http://127.0.0.1:8787/debug/claude/capture
```

`/debug/sites` also reports queue depth, the last 20 results and whether a
browser is open. A failing request writes
`debug/<time>-<site>-<reason>/{screenshot.png,dom.html,meta.json}` and appends
the path to the error message.

## Timing knobs

Per site in `gateway.config.json`:

- `readyTimeoutMs` — how long to wait for the composer (default 20 s).
- `firstTokenTimeoutMs` — how long before an empty reply is a timeout (60 s).
- `settleMs` — text-unchanged window when no stop selector exists (2.5 s).
- `maxResponseMs` — hard cap for one generation.
- `minDelayMs` / `maxQueue` — politeness and backpressure for that site.

A site whose stop button disappears *before* the final render is handled by a
150 ms grace period after the button goes, so the last chunk is not dropped.

## Account-free providers (checked 2026-12-13)

Composer selectors were verified on the live pages in a headless Chromium
profile. Reply containers were verified only where a fresh profile could get an
answer from the site; the rest are best effort until `bun run doctor <id>`
confirms them.

| Provider | Composer | Reply verified |
|---|---|---|
| `brave` | `textarea#tap-input-field` | yes (`div.message.assistant.llm-output`) |
| `lumo` | `textarea.composer` | yes (`div.progressive-markdown-content`) |
| `duckduckgo` | `textarea[placeholder*="Ask anything"]` | no (consent dialog on a new profile) |
| `qwen` | `textarea.message-input-textarea` | no (reply never rendered anonymously) |
| `zai` | `textarea#chat-input` | no (slider challenge) |
| `kimi` | `div.chat-input-editor` | no (guest prompt turns into a login wall) |
| `google-ai-mode` | `textarea.ITIRGe` | no (answer is slow and nested) |

When one of these drifts, run `bun run doctor <id>`, copy the selector that
matched from its report, and override it under `sites.<id>.selectors` instead of
editing the code.
