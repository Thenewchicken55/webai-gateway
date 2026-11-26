"""OpenAI-compatible FastAPI server."""
from __future__ import annotations

import asyncio
import hmac
import json
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Header, Request
from fastapi.responses import JSONResponse, StreamingResponse

from .adapters import REGISTRY
from .browser import BrowserManager
from .config import Settings, resolve_api_key
from .errors import BadRequest, GatewayError
from .prompt import estimate_tokens, flatten_messages
from .runner import SiteRunner

MODEL_PREFIX = "webai/"


def err_response(e: GatewayError) -> JSONResponse:
    return JSONResponse(status_code=e.status, content={"error": {
        "message": e.message, "type": e.etype, "code": e.code, "param": None, "site": e.site}})


def create_app(settings: Settings, adapters: dict | None = None, api_key: str | None = None,
               headless: bool | None = None) -> FastAPI:
    key = api_key or resolve_api_key(settings, create=True)
    state: dict = {"runners": {}, "manager": None}

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if adapters is not None:
            ads = adapters
        else:
            mgr = BrowserManager(settings, headless=headless)
            state["manager"] = mgr
            ads = {}
            for name, cls in REGISTRY.items():
                sc = settings.site(name)
                if not sc.enabled:
                    continue
                ads[name] = cls((lambda n=name: mgr.page(n)), sc, settings.debug_dir,
                                release=(lambda n=name: mgr.release(n)))
        for name, ad in ads.items():
            sc = settings.site(name)
            r = SiteRunner(ad, sc.min_delay_s, sc.max_queue)
            r.start()
            state["runners"][name] = r
        yield
        for r in state["runners"].values():
            await r.stop()
        if state["manager"]:
            await state["manager"].close()

    app = FastAPI(title="webai-gateway", lifespan=lifespan)
    app.state.gw = state

    @app.exception_handler(GatewayError)
    async def _h(_: Request, e: GatewayError):
        return err_response(e)

    async def auth(authorization: str | None = Header(default=None)):
        tok = ""
        if authorization and authorization.lower().startswith("bearer "):
            tok = authorization[7:].strip()
        if not tok or not hmac.compare_digest(tok.encode(), key.encode()):
            raise _Unauthorized()
        return True

    class _Unauthorized(GatewayError):
        status = 401
        code = "invalid_api_key"
        etype = "invalid_request_error"
        def __init__(self):
            super().__init__("Incorrect or missing API key (Authorization: Bearer ...).")

    def resolve_site(model: str | None) -> str:
        m = (model or "").strip()
        if m.startswith(MODEL_PREFIX):
            m = m[len(MODEL_PREFIX):]
        if m not in state["runners"]:
            e = GatewayError(f"The model `{model}` does not exist. Available: "
                             f"{', '.join(MODEL_PREFIX + n for n in state['runners'])}")
            e.status, e.code, e.etype = 404, "model_not_found", "invalid_request_error"
            raise e
        return m

    @app.get("/healthz")
    async def healthz():
        return {"ok": True}

    @app.get("/v1/models", dependencies=[Depends(auth)])
    async def models():
        now = int(time.time())
        return {"object": "list", "data": [
            {"id": MODEL_PREFIX + n, "object": "model", "created": now, "owned_by": "webai-gateway"}
            for n in state["runners"]]}

    @app.post("/v1/chat/completions", dependencies=[Depends(auth)])
    async def chat(request: Request):
        try:
            body = await request.json()
        except Exception:
            raise BadRequest("Body must be JSON")
        if not isinstance(body, dict):
            raise BadRequest("Body must be a JSON object")
        site = resolve_site(body.get("model"))
        prompt = flatten_messages(body.get("messages") or [])
        if len(prompt) > settings.max_prompt_chars:
            raise BadRequest(f"Prompt too long ({len(prompt)} > {settings.max_prompt_chars} chars)")
        stream = bool(body.get("stream"))
        model_id = MODEL_PREFIX + site
        runner: SiteRunner = state["runners"][site]
        job = runner.submit(prompt)  # may raise QueueFull
        cid = "chatcmpl-" + uuid.uuid4().hex[:24]
        created = int(time.time())
        ptoks = estimate_tokens(prompt)

        def chunk(delta: dict, finish=None):
            return "data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": created,
                                          "model": model_id,
                                          "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}) + "\n\n"

        if not stream:
            parts: list[str] = []
            try:
                while True:
                    kind, val = await job.out.get()
                    if kind == "delta":
                        parts.append(val)
                    elif kind == "error":
                        raise val
                    else:
                        break
            finally:
                job.cancel.set()  # no-op if finished; stops generation if the client went away
            text = "".join(parts)
            ctoks = estimate_tokens(text)
            return {"id": cid, "object": "chat.completion", "created": created, "model": model_id,
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": ptoks, "completion_tokens": ctoks, "total_tokens": ptoks + ctoks,
                              "note": "estimated (chars/4); web UIs report no usage"}}

        # streaming: wait for the first event so early failures are proper HTTP errors
        first = await job.out.get()
        if first[0] == "error":
            job.cancel.set()
            raise first[1]

        async def gen():
            try:
                yield chunk({"role": "assistant", "content": ""})
                ev = first
                while True:
                    kind, val = ev
                    if kind == "delta":
                        yield chunk({"content": val})
                    elif kind == "error":
                        yield "data: " + json.dumps({"error": {"message": val.message, "type": val.etype,
                                                               "code": val.code, "site": val.site}}) + "\n\n"
                        break
                    else:
                        yield chunk({}, "stop")
                        break
                    ev = await job.out.get()
                yield "data: [DONE]\n\n"
            finally:
                job.cancel.set()  # client disconnect => stop generating

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    # ---- debug endpoints (auth required) ----
    def _adapter(site: str):
        r = state["runners"].get(site)
        if not r:
            raise BadRequest(f"unknown or disabled site `{site}`")
        return r

    @app.get("/debug/sites", dependencies=[Depends(auth)])
    async def dbg_sites():
        mgr = state["manager"]
        return {n: {"queue_depth": r.depth, "browser_open": bool(mgr and mgr.is_open(n)),
                    "last_error": getattr(r.adapter, "last_error", None),
                    "last_ok": getattr(r.adapter, "last_ok", None),
                    "min_delay_s": r.min_delay_s} for n, r in state["runners"].items()}

    async def _exclusive(r: SiteRunner, coro_fn):
        # debug actions touch the shared page: only when the site is idle
        if r.busy or r.queue.qsize():
            raise BadRequest("site is busy; try again when idle")
        r.busy = True
        try:
            return await coro_fn()
        finally:
            r.busy = False

    @app.post("/debug/{site}/check", dependencies=[Depends(auth)])
    async def dbg_check(site: str):
        r = _adapter(site)
        return await _exclusive(r, r.adapter.check)

    @app.get("/debug/{site}/selectors", dependencies=[Depends(auth)])
    async def dbg_selectors(site: str):
        r = _adapter(site)
        return await _exclusive(r, r.adapter.selector_report)

    @app.post("/debug/{site}/capture", dependencies=[Depends(auth)])
    async def dbg_capture(site: str):
        r = _adapter(site)
        return {"path": await _exclusive(r, lambda: r.adapter.capture("manual"))}

    @app.post("/debug/{site}/release", dependencies=[Depends(auth)])
    async def dbg_release(site: str):
        """Close the site's browser so `./webai login <site>` can use the profile."""
        r = _adapter(site)
        mgr = state["manager"]
        if mgr:
            await _exclusive(r, lambda: mgr.release(site))
        return {"released": site}

    return app
