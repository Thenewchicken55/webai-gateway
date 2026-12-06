"""Failure artifacts: screenshot + trimmed DOM + selector match report."""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

MAX_DOM = 300_000


async def capture(page, debug_dir: Path, site: str, reason: str, selector_report: dict | None = None) -> str:
    ts = time.strftime("%Y%m%d-%H%M%S")
    safe = re.sub(r"[^a-zA-Z0-9_.-]+", "_", reason)[:40]
    d = Path(debug_dir) / f"{ts}-{site}-{safe}"
    d.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(debug_dir, 0o700)
        os.chmod(d, 0o700)
    except OSError:
        pass
    meta = {"site": site, "reason": reason, "time": ts}
    try:
        meta["url"] = page.url
        meta["title"] = await page.title()
    except Exception as e:  # noqa
        meta["meta_error"] = repr(e)
    try:
        await page.screenshot(path=str(d / "screenshot.png"), timeout=8000)
    except Exception as e:
        meta["screenshot_error"] = repr(e)
    try:
        html = await page.evaluate(
            """() => { const c = document.documentElement.cloneNode(true);
                c.querySelectorAll('script,style,svg,link,noscript').forEach(e => e.remove());
                return c.outerHTML; }""")
        (d / "dom.html").write_text(html[:MAX_DOM])
    except Exception as e:
        meta["dom_error"] = repr(e)
    if selector_report is not None:
        meta["selectors"] = selector_report
    (d / "meta.json").write_text(json.dumps(meta, indent=2))
    return str(d)
