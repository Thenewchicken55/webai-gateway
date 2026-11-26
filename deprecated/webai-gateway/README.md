# webai-gateway (deprecated)

> **DEPRECATED (2026-11-26):** this Python/FastAPI implementation is frozen. Its features were merged into the TypeScript gateway at the repository root, which is the maintained project. Do not fix bugs here. See [`../README.md`](../README.md) for the deprecation notice and the feature mapping, and the root [`README.md`](../../README.md) for current setup.

A **personal-use, localhost-only** OpenAI-compatible API (`/v1/chat/completions`, `/v1/models`) that
fulfils requests by driving the *free consumer chat web UIs* with Playwright (Chrome/Chromium) and
**your own logged-in accounts** (one persistent browser profile per site).

| Model id | Site |
|---|---|
| `webai/chatgpt` | chatgpt.com |
| `webai/gemini` | gemini.google.com |
| `webai/claude` | claude.ai |
| `webai/grok` | grok.com |
| `webai/deepseek` | chat.deepseek.com |

## Hard limits (by design, please keep them)
One account per site, yours. **No** account rotation/pooling, **no** captcha solving, **no** stealth plugins or
fingerprint spoofing, **no** rate-limit evasion. If a site shows a login wall → HTTP 503 `needs_login`.
Captcha / Cloudflare / block page → HTTP 503 `needs_human`; the request stops and nothing tries to get past it.
Site "limit reached" messages → 429 `rate_limited`, no retry. A per-site minimum delay (default 5 s) separates requests.
Also check each site's terms of service for automated use of consumer UIs; this tool is for low personal volume.

## Layout
```
webai                      # wrapper: ./webai <serve|login|check|doctor|keygen|models>
webai_gateway/
  server.py                # FastAPI app (OpenAI API + /debug/* endpoints)
  runner.py                # per-site FIFO queue, serialization, min delay, queue-full -> 429
  prompt.py                # messages[] -> single prompt flattening
  browser.py               # persistent per-site Playwright contexts (profiles/<site>)
  debug.py                 # screenshot + trimmed DOM + selector report on failure
  config.py  errors.py  cli.py
  adapters/
    base.py                # shared logic: login/challenge detection, send, DOM-observed streaming, cancel
    chatgpt.py gemini.py claude.py grok.py deepseek.py   # URLs + SELECTORS block each (the file to edit when a UI changes)
config/config.yaml         # local settings (no secrets); config.example.yaml documents all options
config/api_key             # generated API key, mode 600 (gitignored)
profiles/<site>/           # browser profiles = your logins/cookies (mode 700, gitignored; treat as secret)
debug/                     # failure artifacts (may contain page content; mode 700, gitignored)
tests/                     # pytest: unit + mock-browser tests
scripts/test_api.sh scripts/test_openai_sdk.py   # live smoke tests (curl / OpenAI SDK)
```

## Setup (already done on this box)
```bash
cd /workspace/webai-gateway
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt && playwright install chromium   # system google-chrome is used if present
```

## API key
Taken from `$WEBAI_API_KEY`, else the file `config/api_key` (created automatically with mode 600 on first
`./webai serve` or `./webai keygen`; never printed or logged). Send it as `Authorization: Bearer <key>`.
Server binds `127.0.0.1:8787` by default (`server.host/port` in config, or `WEBAI_HOST/WEBAI_PORT`).

## 1. Log in once per site (headed, on the box desktop)
```bash
DISPLAY=:3 ./webai login chatgpt
DISPLAY=:3 ./webai login gemini
DISPLAY=:3 ./webai login claude
DISPLAY=:3 ./webai login grok
DISPLAY=:3 ./webai login deepseek
```
This launches a **plain, non-automated** Chrome window (no Playwright/automation flags, so Google/Cloudflare
sign-in flows work normally) on `profiles/<site>`. Sign in with your own account, solve any captcha yourself,
**close the window**. Then check: `./webai check <site>` → `{"status":"ok"}`.
A profile can only be open in one browser at a time: stop the server (or `POST /debug/<site>/release`) before `login`.

## 2. Run
```bash
./webai serve                 # default; sites use headless unless config says headless:false
./webai serve --headed        # all site browsers visible on $DISPLAY (useful when a site challenges headless)
```
`config/config.yaml` currently sets `chatgpt` and `claude` to `headless: false`: on this box Cloudflare served a
"Just a moment..." challenge to headless Chromium on those two (the headed browser got the normal page). We do not
work around that; those two just run as a visible browser on `DISPLAY` (set `DISPLAY=:3`).

## 3. Use
```bash
scripts/test_api.sh webai/gemini "Say hi"            # curl: models, 401, non-stream, stream
.venv/bin/python scripts/test_openai_sdk.py webai/claude "Say hi"
```
```python
from openai import OpenAI
c = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key=open("config/api_key").read().strip())
print(c.chat.completions.create(model="webai/grok", messages=[{"role":"user","content":"hi"}]).choices[0].message.content)
```
Each request opens a **new chat**, with the whole `messages` array flattened into one prompt (system → "Instructions"
block, earlier turns → "Conversation so far", last user message → "Current user message"; a lone user message is sent
verbatim). Requests per site are queued FIFO and run one at a time; queue full (default 8) → 429.
Ignored: `temperature`, `max_tokens`, `tools`, images etc. `usage` is a chars/4 estimate. Replies are the DOM text
converted to light markdown (code fences, lists, bold, links, tables).

### Errors (OpenAI-style `{"error":{message,type,code,site}}`)
| HTTP | code | meaning / action |
|---|---|---|
| 401 | invalid_api_key | wrong/missing bearer |
| 404 | model_not_found | unknown `model` |
| 503 | needs_login | login wall; run the login command in the message |
| 503 | needs_human | captcha/challenge/block page; resolve it yourself in a headed browser |
| 429 | rate_limited / queue_full | site limit message detected, or local queue full |
| 504 | response_timeout | no first token (`first_token_timeout_s`) or `max_response_s` exceeded |
| 502 | adapter_error | page state unexpected / selectors drifted → see debug artifacts |
For streaming, failures *before the first token* are normal HTTP errors; after that an `error` SSE event is sent, then `[DONE]`.

## Debugging when a site UI changes
Every failure saves `debug/<time>-<site>-<reason>/{screenshot.png,dom.html,meta.json}` (meta has a per-selector
count/visible report) and the path is appended to the error message.
* `./webai doctor <site> [--headed]` – runs the login check, prints the selector match report, saves artifacts.
* Server up: `GET /debug/sites`, `POST /debug/<site>/check`, `GET /debug/<site>/selectors`, `POST /debug/<site>/capture`,
  `POST /debug/<site>/release` (all need the bearer key; refuse while the site is busy).
* Fix selectors in `webai_gateway/adapters/<site>.py` (`SELECTORS`) or without code edits in `config/config.yaml`:
  ```yaml
  sites:
    gemini:
      selectors:
        input: ["rich-textarea div.ql-editor"]     # replaces that group's default list
  ```
Debug DOM/screenshots can contain your conversations/account info; they stay local (dir mode 700).

## Tests
```bash
.venv/bin/python -m pytest -q          # 27 tests, ~25 s
```
* prompt flattening, API-key handling, config overrides
* FastAPI app with fake adapters: auth, models, stream/non-stream SSE shape, error mapping, queue serialization, min delay, queue-full, cancel
* the **real adapter code against a mock chat page** in headless Chromium: login wall, foreign-host redirect, captcha/turnstile ⇒ `needs_human`, DOM-observed incremental streaming, markdown extraction, Enter fallback, stop-button on cancel, timeout, debug artifacts, selector overrides

## Known caveats
**the logged-in paths of all five
adapters (selectors for composer / send / stop / reply, completion detection) are unverified against the real sites**
because no accounts were available; expect to tune `SELECTORS` using `doctor` after your first login.
Other: reply completion = (stop button gone, or no stop selector) and text unchanged for `settle_s` (2.5 s);
DeepSeek has no stop selector so it relies on that; UIs change often; sites may show limits, "thinking" widgets or
model pickers that alter DOM; one tab per site; chats pile up in your account history (no auto-delete);
no file/image input, no tool calling, no sampling parameters.
