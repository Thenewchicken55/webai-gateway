"""Drive the real SiteAdapter code against a local mock chat page in headless Chromium.

Proves: login-wall detection, challenge => needs_human, send, DOM-streaming deltas,
markdown extraction, cancel, timeouts and debug artifacts. (Real sites are NOT exercised here.)
"""
import asyncio
from urllib.parse import urlparse, parse_qs

import pytest
from playwright.async_api import async_playwright

from webai_gateway.adapters.base import Selectors, SiteAdapter
from webai_gateway.config import SiteConfig
from webai_gateway.errors import AdapterError, Cancelled, NeedsHuman, NeedsLogin, ResponseTimeout

PAGE = """<!doctype html><html><head><title>%(title)s</title></head><body>
%(body)s
<script>
const REPLY = [ '<p>Hello <strong>world</strong>, use <code>x=1</code>.</p>',
  '<ul><li>one</li><li>two</li></ul>', '<pre><code class="language-python">print("hi")\\nprint(2)</code></pre>' ];
function go() {
  const t = document.getElementById('in'); if (!t || !t.value.trim()) return;
  const prompt = t.value; t.value = '';
  const u = document.createElement('div'); u.className = 'msg user'; u.textContent = prompt; document.body.appendChild(u);
  if (%(silent)s) return;
  const a = document.createElement('div'); a.className = 'msg assistant'; document.body.appendChild(a);
  const stop = document.getElementById('stop'); stop.style.display = 'block';
  let i = 0; const parts = ['<p>echo: ' + prompt.replace(/</g,'&lt;') + '</p>'].concat(REPLY);
  window.__stopped = false; stop.onclick = () => { window.__stopped = true; stop.style.display = 'none'; };
  const iv = setInterval(() => {
    if (window.__stopped || i >= parts.length) { clearInterval(iv); stop.style.display = 'none'; return; }
    a.innerHTML += parts[i++];
  }, 400);
}
const t = document.getElementById('in');
if (t) { t.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } });
  const s = document.getElementById('send'); if (s) s.onclick = go; }
</script></body></html>"""

CHAT = '<textarea id="in"></textarea><button id="send">Send</button><button id="stop" style="display:none">Stop</button>'


async def serve(route):
    u = urlparse(route.request.url)
    mode = parse_qs(u.query).get("mode", ["ok"])[0]
    title, body, silent = "Mock Chat", CHAT, "false"
    if u.hostname == "login.other.test":
        title, body = "Sign in", "<input type=password>"
    elif mode == "login":
        body = '<button class="login">Log in</button>'
    elif mode == "redirect":
        body = '<script>location.href="https://login.other.test/login"</script>'
    elif mode == "captcha":
        title, body = "Just a moment...", "<p>Verifying you are human</p>"
    elif mode == "turnstile":
        body = CHAT + '<iframe src="https://challenges.cloudflare.com/x" width=100 height=100></iframe>'
    elif mode == "silent":
        silent = "true"
    elif mode == "nobutton":
        body = '<textarea id="in"></textarea><button id="stop" style="display:none">Stop</button>'
    await route.fulfill(status=200, content_type="text/html",
                  body=PAGE % {"title": title, "body": body, "silent": silent})


class Mock(SiteAdapter):
    name, display = "mock", "Mock"
    home_url = new_chat_url = "https://mock.test/?mode=ok"
    host_suffixes = ("mock.test",)
    login_url_patterns = ()
    SELECTORS = Selectors(
        input=["#in"], send_button=["#send"], stop_button=["#stop"],
        assistant_message=["div.msg.assistant"], logged_out=["button.login"], logged_in=[])


@pytest.fixture
async def make(tmp_path):
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        ctx = await browser.new_context()
        await ctx.route(lambda url: ("mock.test" in url or "other.test" in url), serve)
        page = await ctx.new_page()

        def build(mode="ok", **cfg):
            c = SiteConfig(ready_timeout_s=5, settle_s=0.8, poll_s=0.1, **cfg)
            a = Mock(lambda: _ret(page), c, tmp_path)
            a.home_url = a.new_chat_url = f"https://mock.test/?mode={mode}"
            return a
        yield build, page, tmp_path
        await browser.close()


async def _ret(x):
    return x


async def collect(ad, prompt="hello", cancel=None):
    return [d async for d in ad.complete(prompt, cancel or asyncio.Event())]


async def test_happy_path_streams_markdown(make):
    build, page, _ = make
    deltas = await collect(build(), "hi <b>there</b>")
    full = "".join(deltas)
    assert len(deltas) >= 3, deltas          # observed incremental growth, not one blob
    assert "echo: hi <b>there</b>" in full
    assert "Hello **world**, use `x=1`." in full
    assert "- one\n- two" in full
    assert '```python\nprint("hi")\nprint(2)\n```' in full


async def test_multiline_prompt_and_no_send_button(make):
    build, _, _ = make
    full = "".join(await collect(build("nobutton"), "line1\nline2"))   # falls back to Enter
    assert "line1" in full and "line2" in full


async def test_login_wall(make):
    build, _, tmp = make
    with pytest.raises(NeedsLogin) as e:
        await collect(build("login"))
    assert "./webai login mock" in e.value.message and "debug artifacts" in e.value.message
    assert any(tmp.glob("*mock-needs_login/screenshot.png"))
    assert any(tmp.glob("*mock-needs_login/dom.html"))


async def test_redirect_to_foreign_host_is_login(make):
    build, _, _ = make
    with pytest.raises(NeedsLogin):
        await build("redirect").ensure_logged_in()


@pytest.mark.parametrize("mode", ["captcha", "turnstile"])
async def test_challenge_is_needs_human_and_stops(make, mode):
    build, page, _ = make
    with pytest.raises(NeedsHuman):
        await collect(build(mode))


async def test_check_statuses(make):
    build, _, _ = make
    assert (await build("ok").check())["status"] == "ok"
    assert (await build("login").check())["status"] == "needs_login"
    assert (await build("captcha").check())["status"] == "needs_human"


async def test_first_token_timeout(make):
    build, _, tmp = make
    with pytest.raises(ResponseTimeout):
        await collect(build("silent", first_token_timeout_s=1.5))
    assert any(tmp.glob("*mock-response_timeout"))


async def test_cancel_clicks_stop(make):
    build, page, _ = make
    cancel = asyncio.Event()
    got = []
    with pytest.raises(Cancelled):
        async for d in build().complete("x", cancel):
            got.append(d)
            cancel.set()
    assert await page.evaluate("window.__stopped") is True


async def test_selector_override_from_config(make):
    build, page, _ = make
    a = build(selectors={"input": ["#nope"]})
    assert a.sel.input == ["#nope"]
    with pytest.raises(AdapterError):
        await a.new_chat()
