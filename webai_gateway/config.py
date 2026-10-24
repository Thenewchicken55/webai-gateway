"""Configuration: defaults < config/config.yaml < environment.

The API key is NEVER stored in config.yaml. It comes from $WEBAI_API_KEY or the
file config/api_key (mode 600; auto-generated on first `serve`/`keygen`).
"""
from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

import yaml

ROOT = Path(os.environ.get("WEBAI_HOME") or Path(__file__).resolve().parent.parent)

SITE_NAMES = ["chatgpt", "gemini", "claude", "grok", "deepseek"]


@dataclass
class SiteConfig:
    enabled: bool = True
    min_delay_s: float = 5.0           # min gap between two requests to this site
    ready_timeout_s: float = 20.0      # time for the page to show input or a login wall
    first_token_timeout_s: float = 60.0
    max_response_s: float = 300.0
    settle_s: float = 2.5              # text unchanged + not generating => done
    poll_s: float = 0.25
    max_queue: int = 8
    headless: bool | None = None       # per-site override of browser.headless (e.g. false for sites that challenge headless)
    selectors: dict = field(default_factory=dict)  # per-site selector overrides


@dataclass
class Settings:
    host: str = "127.0.0.1"
    port: int = 8787
    headless: bool = True
    browser_executable: str | None = None   # default: system google-chrome, else playwright chromium
    profiles_dir: Path = ROOT / "profiles"
    debug_dir: Path = ROOT / "debug"
    api_key_file: Path = ROOT / "config" / "api_key"
    max_prompt_chars: int = 100_000
    sites: dict[str, SiteConfig] = field(default_factory=dict)

    def site(self, name: str) -> SiteConfig:
        return self.sites.setdefault(name, SiteConfig())


def load_settings(path: Path | None = None) -> Settings:
    s = Settings()
    path = Path(path or os.environ.get("WEBAI_CONFIG") or ROOT / "config" / "config.yaml")
    raw: dict = {}
    if path.exists():
        raw = yaml.safe_load(path.read_text()) or {}
    srv = raw.get("server", {})
    s.host = os.environ.get("WEBAI_HOST", srv.get("host", s.host))
    s.port = int(os.environ.get("WEBAI_PORT", srv.get("port", s.port)))
    br = raw.get("browser", {})
    s.headless = bool(br.get("headless", s.headless))
    s.browser_executable = os.environ.get("WEBAI_BROWSER") or br.get("executable") or None
    if "profiles_dir" in br:
        s.profiles_dir = (ROOT / br["profiles_dir"]).resolve()
    if "debug_dir" in raw:
        s.debug_dir = (ROOT / raw["debug_dir"]).resolve()
    if "api_key_file" in raw:
        s.api_key_file = (ROOT / raw["api_key_file"]).resolve()
    s.max_prompt_chars = int(raw.get("max_prompt_chars", s.max_prompt_chars))
    for name in SITE_NAMES:
        sc = SiteConfig()
        for k, v in (raw.get("sites", {}).get(name) or {}).items():
            if hasattr(sc, k):
                setattr(sc, k, v)
        s.sites[name] = sc
    return s


def resolve_api_key(settings: Settings, create: bool = True) -> str | None:
    """Env var wins, then key file. Optionally create the file. Never logs the key."""
    env = os.environ.get("WEBAI_API_KEY", "").strip()
    if env:
        return env
    f = settings.api_key_file
    if f.exists():
        k = f.read_text().strip()
        if k:
            return k
    if not create:
        return None
    f.parent.mkdir(parents=True, exist_ok=True)
    key = "webai-" + secrets.token_urlsafe(32)
    fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(key + "\n")
    return key
