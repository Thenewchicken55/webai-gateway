"""Generic DOM-driven chat-site adapter.

Per-site subclasses only provide URLs + a `SELECTORS` block (the one place to
fix when a site changes its UI). Everything else (login-wall detection, human
challenge detection, sending, streaming by observing DOM text, cancel) lives here.

Hard rules baked in: no captcha solving, no challenge bypass, no retries on
limits, no stealth. Login wall / challenge => raise NeedsLogin / NeedsHuman.
"""
from __future__ import annotations

import asyncio
import re
import time
from dataclasses import dataclass, field, fields
from typing import AsyncIterator, Awaitable, Callable
from urllib.parse import urlparse

from ..config import SiteConfig
from ..debug import capture
from ..errors import (AdapterError, Cancelled, GatewayError, NeedsHuman, NeedsLogin,
                      RateLimited, ResponseTimeout)

# ---- selector block ------------------------------------------------------

GENERIC_CHALLENGE = [
    'iframe[src*="challenges.cloudflare.com"]',
    'iframe[src*="recaptcha"]',
    'iframe[src*="hcaptcha"]',
    'input[name="cf-turnstile-response"]',
    '#challenge-form', '#cf-challenge-running', '.g-recaptcha', '.h-captcha',
]
CHALLENGE_TITLE_RE = re.compile(r"just a moment|attention required|verify you are human|are you a robot|access denied|captcha|request could not be satisfied|403 forbidden|blocked", re.I)
LIMIT_RE = re.compile(r"too many requests|rate limit|usage limit|reached (your|the|our)[\w ]{0,30}limit|limit (reached|exceeded)|try again (later|in)", re.I)


@dataclass
class Selectors:
    """Each field is a list of CSS selectors (alternatives; any match counts)."""
    input: list[str] = field(default_factory=list)            # prompt box
    send_button: list[str] = field(default_factory=list)      # optional; Enter is used if absent/hidden
    stop_button: list[str] = field(default_factory=list)      # visible while generating
    assistant_message: list[str] = field(default_factory=list)  # one element per assistant reply; last = current
    logged_out: list[str] = field(default_factory=list)       # visible => login wall / logged out
    logged_in: list[str] = field(default_factory=list)        # visible => positively logged in (optional)
    human_challenge: list[str] = field(default_factory=lambda: list(GENERIC_CHALLENGE))
    error_banner: list[str] = field(default_factory=list)     # visible => site-side error/limit message


def apply_overrides(sel: Selectors, overrides: dict | None) -> Selectors:
    names = {f.name for f in fields(Selectors)}
    new = Selectors(**{n: list(getattr(sel, n)) for n in names})
    for k, v in (overrides or {}).items():
        if k in names:
            setattr(new, k, [v] if isinstance(v, str) else list(v))
    return new


# DOM -> light markdown, evaluated in the page on the assistant message element.
EXTRACT_JS = r"""
(root) => {
  const SKIP = new Set(['SCRIPT','STYLE','SVG','BUTTON','NOSCRIPT','TEXTAREA','INPUT']);
  function inline(n, pre) {
    let s = '';
    for (const c of n.childNodes) s += walk(c, pre);
    return s;
  }
  function walk(n, pre) {
    if (n.nodeType === 3) return pre ? n.textContent : n.textContent.replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    const t = n.tagName;
    if (SKIP.has(t) || n.classList.contains('katex-html') || n.getAttribute('aria-hidden') === 'true' && !n.textContent.trim()) return '';
    if (t === 'BR') return '\n';
    if (t === 'PRE') {
      const code = n.querySelector('code') || n;
      const m = (code.className || '').match(/language-([\w+#-]+)/);
      return '\n\n```' + (m ? m[1] : '') + '\n' + code.textContent.replace(/\n$/, '') + '\n```\n\n';
    }
    if (t === 'CODE') return '`' + n.textContent + '`';
    if (/^H[1-6]$/.test(t)) return '\n\n' + '#'.repeat(+t[1]) + ' ' + inline(n, pre).trim() + '\n\n';
    if (t === 'STRONG' || t === 'B') return '**' + inline(n, pre) + '**';
    if (t === 'EM' || t === 'I') return '*' + inline(n, pre) + '*';
    if (t === 'A') { const h = n.getAttribute('href'); const x = inline(n, pre); return h && x.trim() ? '[' + x + '](' + h + ')' : x; }
    if (t === 'LI') {
      const p = n.parentElement; let bullet = '- ';
      if (p && p.tagName === 'OL') bullet = (Array.prototype.indexOf.call(p.children, n) + 1) + '. ';
      return '\n' + bullet + inline(n, pre).trim().replace(/\n/g, '\n  ');
    }
    if (t === 'UL' || t === 'OL') return '\n' + inline(n, pre) + '\n';
    if (t === 'BLOCKQUOTE') return '\n\n' + inline(n, pre).trim().split('\n').map(l => '> ' + l).join('\n') + '\n\n';
    if (t === 'TABLE') {
      const rows = [...n.querySelectorAll('tr')].map(r => '| ' + [...r.children].map(c => c.textContent.trim().replace(/\|/g, '\\|')).join(' | ') + ' |');
      if (rows.length > 1) { const cols = (rows[0].match(/\|/g).length - 1); rows.splice(1, 0, '|' + ' --- |'.repeat(cols)); }
      return '\n\n' + rows.join('\n') + '\n\n';
    }
    if (t === 'P' || t === 'DIV' || t === 'SECTION' || t === 'ARTICLE' || t === 'HR')
      return '\n\n' + inline(n, pre).trim() + '\n\n';
    return inline(n, pre);
  }
  return walk(root, false).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
"""

PROBE_JS = r"""
(groups) => {
  const out = {};
  for (const [k, sels] of Object.entries(groups)) {
    out[k] = sels.map(s => {
      let els = [];
      try { els = [...document.querySelectorAll(s)]; } catch (e) { return {selector: s, error: String(e)}; }
      const vis = els.filter(e => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; });
      return {selector: s, count: els.length, visible: vis.length};
    });
  }
  return out;
}
"""

PageProvider = Callable[[], Awaitable[object]]


class SiteAdapter:
    name = ""
    display = ""
    home_url = ""
    new_chat_url = ""
    host_suffixes: tuple[str, ...] = ()          # navigating to another host => login redirect
    login_url_patterns: tuple[str, ...] = ()     # regexes on page URL => login wall
    SELECTORS = Selectors()

    def __init__(self, page_provider: PageProvider, cfg: SiteConfig, debug_dir, release: Callable[[], Awaitable] | None = None):
        self._page_provider = page_provider
        self.cfg = cfg
        self.sel = apply_overrides(self.SELECTORS, cfg.selectors)
        self.debug_dir = debug_dir
        self._release = release
        self.last_error: str | None = None
        self.last_ok: float | None = None

    # ---- low level helpers ----
    async def page(self):
        return await self._page_provider()

    async def probe(self, page, *groups: str) -> dict:
        data = {g: getattr(self.sel, g) for g in groups}
        res = await page.evaluate(PROBE_JS, data)
        return res

    @staticmethod
    def _any_visible(entries: list[dict]) -> bool:
        return any(e.get("visible", 0) > 0 for e in entries)

    async def selector_report(self) -> dict:
        page = await self.page()
        groups = [f.name for f in fields(Selectors)]
        rep = await self.probe(page, *groups)
        rep["_page"] = {"url": page.url, "title": await page.title()}
        return rep

    async def capture(self, reason: str) -> str | None:
        try:
            page = await self.page()
            try:
                rep = await self.selector_report()
            except Exception:
                rep = None
            return await capture(page, self.debug_dir, self.name, reason, rep)
        except Exception:
            return None

    async def _goto(self, url: str):
        page = await self.page()
        try:
            await page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        except Exception as e:
            raise AdapterError(f"{self.display}: could not load {url}: {type(e).__name__}", self.name)

    # ---- detectors ----
    async def check_human(self, page):
        try:
            title = await page.title()
        except Exception:
            title = ""
        if CHALLENGE_TITLE_RE.search(title or ""):
            raise NeedsHuman(f"{self.display} is showing a bot-check/challenge page (title: {title!r}). "
                             f"Solve it yourself in a headed browser: `./webai login {self.name}`.", self.name)
        try:
            pr = await self.probe(page, "human_challenge")
        except Exception:
            return
        if self._any_visible(pr["human_challenge"]):
            raise NeedsHuman(f"{self.display} is showing a captcha/challenge. "
                             f"Solve it yourself in a headed browser: `./webai login {self.name}`.", self.name)

    def _needs_login(self, why: str) -> NeedsLogin:
        return NeedsLogin(f"{self.display}: not logged in ({why}). Run `./webai login {self.name}` "
                          f"(opens a headed browser on DISPLAY), sign in with your own account, close the window.", self.name)

    def _url_says_login(self, url: str) -> str | None:
        for p in self.login_url_patterns:
            if re.search(p, url):
                return f"redirected to {urlparse(url).netloc}{urlparse(url).path}"
        host = urlparse(url).hostname or ""
        if self.host_suffixes and host and not any(host == h or host.endswith("." + h) for h in self.host_suffixes):
            return f"redirected to {host}"
        return None

    async def ensure_logged_in(self, navigate: bool = True):
        """Load the home page and decide: ok / NeedsLogin / NeedsHuman / AdapterError."""
        page = await self.page()
        if navigate:
            await self._goto(self.home_url)
        deadline = time.monotonic() + self.cfg.ready_timeout_s
        input_seen: float | None = None
        while True:
            await self.check_human(page)
            why = self._url_says_login(page.url)
            if why:
                raise self._needs_login(why)
            pr = await self.probe(page, "logged_out", "logged_in", "input")
            if self._any_visible(pr["logged_out"]):
                raise self._needs_login("login wall visible")
            inp = self._any_visible(pr["input"])
            if inp:
                input_seen = input_seen or time.monotonic()
                if not self.sel.logged_in or self._any_visible(pr["logged_in"]):
                    return
                # input present, no login wall, but positive marker not (yet) seen: short grace then accept
                if time.monotonic() - input_seen > 4.0:
                    return
            if time.monotonic() > deadline:
                raise AdapterError(f"{self.display}: page did not reach a known state within "
                                   f"{self.cfg.ready_timeout_s}s (url={page.url}). Selectors may need updating.", self.name)
            await asyncio.sleep(0.4)

    async def new_chat(self):
        page = await self.page()
        await self._goto(self.new_chat_url or self.home_url)
        deadline = time.monotonic() + self.cfg.ready_timeout_s
        while time.monotonic() < deadline:
            await self.check_human(page)
            why = self._url_says_login(page.url)
            if why:
                raise self._needs_login(why)
            pr = await self.probe(page, "input")
            if self._any_visible(pr["input"]):
                return
            await asyncio.sleep(0.3)
        raise AdapterError(f"{self.display}: prompt box not found after opening a new chat.", self.name)

    async def _count_replies(self, page) -> int:
        pr = await self.probe(page, "assistant_message")
        # a union selector would double count; use the max over alternatives
        return max((e.get("count", 0) for e in pr["assistant_message"]), default=0)

    async def _reply_text(self, page) -> str:
        sel = ", ".join(self.sel.assistant_message)
        loc = page.locator(sel).last
        try:
            return await loc.evaluate(EXTRACT_JS, timeout=3000)
        except Exception:
            return ""

    async def send(self, prompt: str):
        page = await self.page()
        inp = page.locator(", ".join(self.sel.input)).first
        await inp.click()
        await inp.fill(prompt)
        await asyncio.sleep(0.3)
        if self.sel.send_button:
            btn = page.locator(", ".join(self.sel.send_button)).first
            try:
                if await btn.is_visible() and await btn.is_enabled():
                    await btn.click()
                    return
            except Exception:
                pass
        await inp.press("Enter")

    async def stop_generation(self):
        page = await self.page()
        if self.sel.stop_button:
            try:
                await page.locator(", ".join(self.sel.stop_button)).first.click(timeout=2000)
            except Exception:
                pass

    async def _generating(self, page) -> bool:
        if not self.sel.stop_button:
            return False
        pr = await self.probe(page, "stop_button")
        return self._any_visible(pr["stop_button"])

    async def _limit_message(self, page) -> str | None:
        try:
            pr = await self.probe(page, "error_banner")
            if self._any_visible(pr["error_banner"]):
                sel = ", ".join(self.sel.error_banner)
                return (await page.locator(sel).first.inner_text(timeout=2000))[:200]
            body = await page.evaluate("document.body ? document.body.innerText.slice(-4000) : ''")
            m = LIMIT_RE.search(body or "")
            return m.group(0) if m else None
        except Exception:
            return None

    async def stream_reply(self, n_before: int, cancel: asyncio.Event) -> AsyncIterator[str]:
        """Yield text deltas by watching the last assistant message grow."""
        page = await self.page()
        cfg = self.cfg
        start = last_change = time.monotonic()
        emitted = ""
        last_text = ""
        last_human_check = 0.0
        while True:
            now = time.monotonic()
            if cancel.is_set():
                await self.stop_generation()
                raise Cancelled("client disconnected", self.name)
            if now - last_human_check > 2.0:
                last_human_check = now
                await self.check_human(page)
                why = self._url_says_login(page.url)
                if why:
                    raise self._needs_login(why)
            text = ""
            if await self._count_replies(page) > n_before:
                text = await self._reply_text(page)
            if text != last_text:
                last_text = text
                last_change = now
                if text.startswith(emitted) and len(text) > len(emitted):
                    delta = text[len(emitted):]
                    emitted = text
                    yield delta
            generating = await self._generating(page)
            if last_text and not generating and now - last_change >= cfg.settle_s:
                break
            if not last_text:
                if now - start > cfg.first_token_timeout_s:
                    lim = await self._limit_message(page)
                    if lim:
                        raise RateLimited(f"{self.display} appears to show a limit message ({lim!r}). "
                                          f"Not retrying; wait and try later.", self.name)
                    raise ResponseTimeout(f"{self.display}: no reply started within {cfg.first_token_timeout_s}s.", self.name)
            if now - start > cfg.max_response_s:
                await self.stop_generation()
                raise ResponseTimeout(f"{self.display}: response exceeded {cfg.max_response_s}s.", self.name)
            await asyncio.sleep(cfg.poll_s)
        # final reconcile (text may have been rewritten at the very end)
        if last_text.startswith(emitted) and len(last_text) > len(emitted):
            yield last_text[len(emitted):]

    async def complete(self, prompt: str, cancel: asyncio.Event) -> AsyncIterator[str]:
        """Full request flow. Yields deltas. Saves debug artifacts on any failure."""
        try:
            await self.ensure_logged_in()
            await self.new_chat()
            page = await self.page()
            n_before = await self._count_replies(page)
            await self.send(prompt)
            async for d in self.stream_reply(n_before, cancel):
                yield d
            self.last_ok = time.time()
            self.last_error = None
        except Cancelled:
            raise
        except GatewayError as e:
            self.last_error = f"{e.code}: {e.message}"
            art = await self.capture(e.code)
            if art:
                e.message += f" [debug artifacts: {art}]"
                e.args = (e.message,)
            raise
        except Exception as e:
            self.last_error = f"unexpected: {type(e).__name__}"
            art = await self.capture("unexpected")
            if self._release:
                await self._release()  # browser may be dead; relaunch next time
            raise AdapterError(f"{self.display}: unexpected failure ({type(e).__name__}: {str(e)[:200]})"
                               f"{' [debug artifacts: ' + art + ']' if art else ''}", self.name)

    async def check(self) -> dict:
        """Status probe used by CLI/debug endpoint."""
        try:
            await self.ensure_logged_in()
            return {"site": self.name, "status": "ok"}
        except GatewayError as e:
            art = await self.capture(e.code)
            return {"site": self.name, "status": e.code, "message": e.message, "debug": art}
        except Exception as e:
            art = await self.capture("check_unexpected")
            return {"site": self.name, "status": "error", "message": f"{type(e).__name__}: {str(e)[:200]}", "debug": art}
