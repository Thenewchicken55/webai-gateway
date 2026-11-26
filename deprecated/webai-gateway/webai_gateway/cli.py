"""CLI: serve | login <site> | check [site...] | doctor <site> | keygen | models"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess
import sys

from .adapters import REGISTRY
from .browser import BrowserManager, find_browser, profile_dir
from .config import SITE_NAMES, load_settings, resolve_api_key


def _site(s: str) -> str:
    s = s.removeprefix("webai/")
    if s not in REGISTRY:
        raise SystemExit(f"unknown site {s!r}; choose from {', '.join(REGISTRY)}")
    return s


def cmd_serve(a, settings):
    import uvicorn
    from .server import create_app
    resolve_api_key(settings, create=True)  # ensure it exists; never printed
    forced = False if a.headed else None   # None => per-site/global config decides
    headed_any = a.headed or not settings.headless or any(settings.site(s).headless is False for s in SITE_NAMES)
    if headed_any and sys.platform.startswith("linux") and not os.environ.get("DISPLAY"):
        raise SystemExit("headed browsers are configured (--headed or sites.*.headless: false) but DISPLAY is unset (e.g. DISPLAY=:3)")
    host, port = a.host or settings.host, a.port or settings.port
    print(f"webai-gateway on http://{host}:{port}/v1  (headless={'no' if a.headed else 'per config'}); "
          f"API key: $WEBAI_API_KEY or {settings.api_key_file}")
    app = create_app(settings, headless=forced)
    uvicorn.run(app, host=host, port=port, log_level="info")


def cmd_login(a, settings):
    """Plain, non-automated browser window on the persistent profile. The user signs in by hand."""
    site = _site(a.site)
    if sys.platform.startswith("linux") and not os.environ.get("DISPLAY"):
        raise SystemExit("login needs a display: run with DISPLAY=:3 (the box desktop).")
    exe = find_browser(settings)
    if not exe:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            exe = p.chromium.executable_path
    prof = profile_dir(settings, site)
    url = REGISTRY[site].home_url
    cmd = [exe, f"--user-data-dir={prof}", "--password-store=basic", "--no-first-run",
           "--no-default-browser-check", "--new-window", url]
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        cmd.insert(1, "--no-sandbox")
    print(f"Opening {site} in a normal (non-automated) browser window using profile {prof}\n"
          f"Sign in with your own account (solve any captcha yourself), then CLOSE the window.\n"
          f"If the server is running, release the profile first: POST /debug/{site}/release")
    rc = subprocess.call(cmd, stderr=subprocess.DEVNULL)  # chrome is very noisy about dbus/gpu on headless boxes
    print(f"Browser closed (exit {rc}). Verify with: ./webai check {site}")


async def _with_adapters(settings, sites, headless, fn):
    mgr = BrowserManager(settings, headless=headless)
    try:
        for s in sites:
            ad = REGISTRY[s]((lambda n=s: mgr.page(n)), settings.site(s), settings.debug_dir,
                             release=(lambda n=s: mgr.release(n)))
            await fn(s, ad)
    finally:
        await mgr.close()


def cmd_check(a, settings):
    sites = [_site(s) for s in a.sites] or [s for s in SITE_NAMES if settings.site(s).enabled]
    headless = not a.headed

    async def run(s, ad):
        print(json.dumps(await ad.check()))
    asyncio.run(_with_adapters(settings, sites, headless, run))


def cmd_doctor(a, settings):
    site = _site(a.site)

    async def run(s, ad):
        res = await ad.check()
        print(json.dumps(res, indent=2))
        print(json.dumps(await ad.selector_report(), indent=2))
        print("artifacts:", await ad.capture("doctor"))
    asyncio.run(_with_adapters(settings, [site], not a.headed, run))


def cmd_keygen(a, settings):
    existed = settings.api_key_file.exists()
    resolve_api_key(settings, create=True)
    print(f"API key {'already present at' if existed else 'created at'} {settings.api_key_file} (not printed). "
          f"`cat` it yourself, or set $WEBAI_API_KEY.")


def cmd_models(a, settings):
    for s in SITE_NAMES:
        print("webai/" + s)


def main(argv=None):
    p = argparse.ArgumentParser(prog="webai")
    p.add_argument("--config")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve"); s.add_argument("--host"); s.add_argument("--port", type=int)
    s.add_argument("--headed", action="store_true", help="run site browsers visibly on $DISPLAY")
    s.set_defaults(fn=cmd_serve)
    s = sub.add_parser("login"); s.add_argument("site"); s.set_defaults(fn=cmd_login)
    s = sub.add_parser("check"); s.add_argument("sites", nargs="*"); s.add_argument("--headed", action="store_true")
    s.set_defaults(fn=cmd_check)
    s = sub.add_parser("doctor"); s.add_argument("site"); s.add_argument("--headed", action="store_true")
    s.set_defaults(fn=cmd_doctor)
    sub.add_parser("keygen").set_defaults(fn=cmd_keygen)
    sub.add_parser("models").set_defaults(fn=cmd_models)
    a = p.parse_args(argv)
    settings = load_settings(a.config)
    a.fn(a, settings)


if __name__ == "__main__":
    main()
