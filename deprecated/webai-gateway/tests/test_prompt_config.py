import sys

import pytest
from webai_gateway.config import Settings, load_settings, resolve_api_key
from webai_gateway.errors import BadRequest
from webai_gateway.prompt import flatten_messages


def test_single_user_passthrough():
    assert flatten_messages([{"role": "user", "content": "hi"}]) == "hi"


def test_system_and_history():
    p = flatten_messages([
        {"role": "system", "content": "Be terse."},
        {"role": "user", "content": "A?"},
        {"role": "assistant", "content": "B."},
        {"role": "user", "content": [{"type": "text", "text": "C?"}, {"type": "image_url", "image_url": {"url": "x"}}]},
    ])
    assert "Be terse." in p and "User: A?" in p and "Assistant: B." in p
    assert p.rstrip().endswith("[image omitted: not supported by webai-gateway]")
    assert p.index("Instructions") < p.index("Conversation so far") < p.index("Current user message")


def test_only_system_and_empty():
    assert flatten_messages([{"role": "system", "content": "x"}]) == "x"
    with pytest.raises(BadRequest):
        flatten_messages([])


@pytest.mark.parametrize("bad", ["hi", {"role": "user"}, ["x"], [{"role": "user", "content": 5}]])
def test_malformed_messages_are_bad_request(bad):
    with pytest.raises(BadRequest):
        flatten_messages(bad)


def test_trailing_assistant_gets_continue():
    p = flatten_messages([{"role": "user", "content": "a"}, {"role": "assistant", "content": "b"}])
    assert "Please continue." in p


def test_api_key_env_then_file(tmp_path, monkeypatch):
    s = Settings(api_key_file=tmp_path / "k")
    monkeypatch.delenv("WEBAI_API_KEY", raising=False)
    assert resolve_api_key(s, create=False) is None
    k = resolve_api_key(s)
    assert k.startswith("webai-")
    if sys.platform != "win32":  # POSIX permission bits are not enforced on Windows
        assert (tmp_path / "k").stat().st_mode & 0o777 == 0o600
    assert resolve_api_key(s) == k
    monkeypatch.setenv("WEBAI_API_KEY", "envkey")
    assert resolve_api_key(s) == "envkey"


def test_load_settings_site_overrides(tmp_path):
    f = tmp_path / "c.yaml"
    f.write_text("sites:\n  claude: {min_delay_s: 9, headless: false}\n")
    s = load_settings(f)
    assert s.site("claude").min_delay_s == 9 and s.site("claude").headless is False
    assert s.site("grok").min_delay_s == 5.0
