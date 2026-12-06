"""Persistent per-site browser profiles via Playwright.

No stealth, no fingerprint tweaks: stock Playwright launch with a persistent
user-data-dir per site, so the user's own logins persist.
"""
from __future__ import annotations

import asyncio
import os
import shutil
from pathlib import Path

from .config import Settings


def find_browser(settings: Settings) -> str | None:
    """Executable to use for BOTH login mode and run mode (same binary => same cookie format)."""
    if settings.browser_executable:
        return settings.browser_executable
    for name in ("google-chrome", "google-chrome-stable"):
        p = shutil.which(name)
        if p:
            return p
    for p in ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
              "/Applications/Chromium.app/Contents/MacOS/Chromium",
              "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
              "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"):
        if os.path.exists(p):
            return p
    return None  # fall back to Playwright's bundled Chromium


def profile_dir(settings: Settings, site: str) -> Path:
    d = settings.profiles_dir / site
    d.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(settings.profiles_dir, 0o700)
        os.chmod(d, 0o700)
    except OSError:
        pass
    return d


class BrowserManager:
    def __init__(self, settings: Settings, headless: bool | None = None):
        self.settings = settings
        self.headless = settings.headless if headless is None else headless
        self._forced = headless is not None  # CLI flag beats per-site config
        self._pw = None
        self._ctx: dict[str, object] = {}
        self._lock = asyncio.Lock()

    async def _start(self):
        if self._pw is None:
            from playwright.async_api import async_playwright
            self._pw = await async_playwright().start()

    async def context(self, site: str):
        async with self._lock:
            ctx = self._ctx.get(site)
            if ctx is not None:
                try:
                    _ = ctx.pages  # raises if closed? (cheap liveness probe)
                    if getattr(ctx, "_webai_closed", False):
                        raise RuntimeError
                    return ctx
                except Exception:
                    self._ctx.pop(site, None)
            await self._start()
            kwargs = dict(
                user_data_dir=str(profile_dir(self.settings, site)),
                headless=self.headless if (self._forced or self.settings.site(site).headless is None) else self.settings.site(site).headless,
                viewport={"width": 1280, "height": 900},
            )
            exe = find_browser(self.settings)
            if exe:
                kwargs["executable_path"] = exe
            ctx = await self._pw.chromium.launch_persistent_context(**kwargs)
            ctx.on("close", lambda *_: setattr(ctx, "_webai_closed", True))
            ctx.set_default_timeout(15_000)
            self._ctx[site] = ctx
            return ctx

    async def page(self, site: str):
        ctx = await self.context(site)
        pages = [p for p in ctx.pages if not p.is_closed()]
        page = pages[0] if pages else await ctx.new_page()
        for extra in pages[1:]:  # keep a single tab per site
            try:
                await extra.close()
            except Exception:
                pass
        return page

    def is_open(self, site: str) -> bool:
        return site in self._ctx and not getattr(self._ctx[site], "_webai_closed", False)

    async def release(self, site: str):
        """Close the site's browser (frees the profile lock, e.g. before `login`)."""
        ctx = self._ctx.pop(site, None)
        if ctx is not None:
            try:
                await ctx.close()
            except Exception:
                pass

    async def close(self):
        for s in list(self._ctx):
            await self.release(s)
        if self._pw is not None:
            try:
                await self._pw.stop()
            finally:
                self._pw = None
