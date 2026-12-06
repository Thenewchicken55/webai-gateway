"""Server + queue tests with fake adapters (no browser)."""
import asyncio
import json

import httpx
import pytest
from asgi_lifespan import LifespanManager

from webai_gateway.config import Settings, SiteConfig
from webai_gateway.errors import NeedsHuman, NeedsLogin
from webai_gateway.runner import SiteRunner
from webai_gateway.server import create_app

KEY = "test-key"
H = {"Authorization": f"Bearer {KEY}"}


class FakeAdapter:
    def __init__(self, name, chunks=("Hel", "lo"), exc=None, delay=0.0):
        self.name, self.chunks, self.exc, self.delay = name, chunks, exc, delay
        self.prompts, self.active, self.max_active, self.starts = [], 0, 0, []
        self.last_error = self.last_ok = None
        self.cancelled = False

    async def complete(self, prompt, cancel):
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        self.starts.append(asyncio.get_event_loop().time())
        self.prompts.append(prompt)
        try:
            if self.exc:
                raise self.exc
            for c in self.chunks:
                if cancel.is_set():
                    self.cancelled = True
                    return
                await asyncio.sleep(self.delay)
                yield c
        finally:
            self.active -= 1

    async def check(self): return {"site": self.name, "status": "ok"}
    async def selector_report(self): return {}
    async def capture(self, r): return "/tmp/x"


def settings(min_delay=0.0, max_queue=8):
    s = Settings()
    for n in ("chatgpt", "gemini"):
        s.sites[n] = SiteConfig(min_delay_s=min_delay, max_queue=max_queue)
    return s


async def client(adapters, **kw):
    app = create_app(settings(**kw), adapters=adapters, api_key=KEY)
    mgr = LifespanManager(app)
    await mgr.__aenter__()
    c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")
    return c, mgr


async def test_auth_and_models():
    c, m = await client({"chatgpt": FakeAdapter("chatgpt"), "gemini": FakeAdapter("gemini")})
    async with c:
        assert (await c.get("/v1/models")).status_code == 401
        assert (await c.get("/v1/models", headers={"Authorization": "Bearer nope"})).status_code == 401
        r = await c.get("/v1/models", headers=H)
        assert [d["id"] for d in r.json()["data"]] == ["webai/chatgpt", "webai/gemini"]
        assert (await c.get("/healthz")).json() == {"ok": True}
    await m.__aexit__(None, None, None)


async def test_non_stream_and_flatten():
    fa = FakeAdapter("chatgpt")
    c, m = await client({"chatgpt": fa})
    async with c:
        r = await c.post("/v1/chat/completions", headers=H, json={
            "model": "webai/chatgpt", "messages": [{"role": "system", "content": "S"}, {"role": "user", "content": "Q"}]})
        j = r.json()
        assert r.status_code == 200 and j["choices"][0]["message"]["content"] == "Hello"
        assert "S" in fa.prompts[0] and "Q" in fa.prompts[0]
    await m.__aexit__(None, None, None)


async def test_stream_sse():
    c, m = await client({"chatgpt": FakeAdapter("chatgpt")})
    async with c:
        async with c.stream("POST", "/v1/chat/completions", headers=H, json={
                "model": "chatgpt", "stream": True, "messages": [{"role": "user", "content": "Q"}]}) as r:
            lines = [l async for l in r.aiter_lines() if l]
    assert lines[-1] == "data: [DONE]"
    chunks = [json.loads(l[6:]) for l in lines[:-1]]
    assert chunks[0]["choices"][0]["delta"]["role"] == "assistant"
    assert "".join(ch["choices"][0]["delta"].get("content", "") for ch in chunks) == "Hello"
    assert chunks[-1]["choices"][0]["finish_reason"] == "stop"
    await m.__aexit__(None, None, None)


@pytest.mark.parametrize("exc,code,status", [
    (NeedsLogin("log in"), "needs_login", 503), (NeedsHuman("captcha"), "needs_human", 503)])
@pytest.mark.parametrize("stream", [False, True])
async def test_errors_are_http_errors(exc, code, status, stream):
    c, m = await client({"chatgpt": FakeAdapter("chatgpt", exc=exc)})
    async with c:
        r = await c.post("/v1/chat/completions", headers=H, json={
            "model": "webai/chatgpt", "stream": stream, "messages": [{"role": "user", "content": "Q"}]})
        assert r.status_code == status and r.json()["error"]["code"] == code
    await m.__aexit__(None, None, None)


async def test_bad_model_and_body():
    c, m = await client({"chatgpt": FakeAdapter("chatgpt")})
    async with c:
        r = await c.post("/v1/chat/completions", headers=H, json={"model": "webai/zzz", "messages": [{"role": "user", "content": "x"}]})
        assert r.status_code == 404 and r.json()["error"]["code"] == "model_not_found"
        r = await c.post("/v1/chat/completions", headers=H, json={"model": "webai/chatgpt", "messages": []})
        assert r.status_code == 400
        for bad in ("hi", [5], [{"role": "user", "content": 5}]):
            r = await c.post("/v1/chat/completions", headers=H, json={"model": "webai/chatgpt", "messages": bad})
            assert r.status_code == 400, bad
    await m.__aexit__(None, None, None)


async def test_serialization_and_min_delay():
    fa = FakeAdapter("chatgpt", chunks=("a",), delay=0.05)
    c, m = await client({"chatgpt": fa}, min_delay=0.4)
    async with c:
        body = {"model": "webai/chatgpt", "messages": [{"role": "user", "content": "Q"}]}
        rs = await asyncio.gather(*[c.post("/v1/chat/completions", headers=H, json=body) for _ in range(3)])
        assert all(r.status_code == 200 for r in rs)
    assert fa.max_active == 1  # serialized
    gaps = [b - a for a, b in zip(fa.starts, fa.starts[1:])]
    assert all(g >= 0.4 for g in gaps), gaps
    await m.__aexit__(None, None, None)


async def test_queue_full():
    fa = FakeAdapter("chatgpt", chunks=("a",), delay=0.3)
    c, m = await client({"chatgpt": fa}, max_queue=2)
    async with c:
        body = {"model": "webai/chatgpt", "messages": [{"role": "user", "content": "Q"}]}
        rs = await asyncio.gather(*[c.post("/v1/chat/completions", headers=H, json=body) for _ in range(4)])
        codes = sorted(r.status_code for r in rs)
        assert codes == [200, 200, 429, 429]
    await m.__aexit__(None, None, None)


async def test_runner_cancel_skips_job():
    fa = FakeAdapter("x", chunks=("a",), delay=0.2)
    r = SiteRunner(fa, 0, 5); r.start()
    j1 = r.submit("1"); j2 = r.submit("2"); j2.cancel.set()
    while (await j1.out.get())[0] != "done":
        pass
    await asyncio.sleep(0.1)
    assert fa.prompts == ["1"]
    await r.stop()
