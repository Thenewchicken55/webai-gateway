#!/usr/bin/env python
"""OpenAI SDK smoke test. Usage: .venv/bin/python scripts/test_openai_sdk.py [model] [prompt]"""
import os
import sys
from pathlib import Path

import openai
from openai import OpenAI

root = Path(__file__).resolve().parent.parent
key = os.environ.get("WEBAI_API_KEY") or (root / "config" / "api_key").read_text().strip()
client = OpenAI(base_url=os.environ.get("WEBAI_BASE", "http://127.0.0.1:8787") + "/v1", api_key=key)
model = sys.argv[1] if len(sys.argv) > 1 else "webai/gemini"
prompt = sys.argv[2] if len(sys.argv) > 2 else "Reply with exactly: pong"

print("models:", [m.id for m in client.models.list().data])
msgs = [{"role": "system", "content": "Be brief."}, {"role": "user", "content": prompt}]
try:
    r = client.chat.completions.create(model=model, messages=msgs)
    print("non-stream:", r.choices[0].message.content)
    print("stream:    ", end="", flush=True)
    for ch in client.chat.completions.create(model=model, messages=msgs, stream=True):
        print(ch.choices[0].delta.content or "", end="", flush=True)
    print()
except openai.APIStatusError as e:   # needs_login / needs_human arrive here as 503
    err = e.body.get("error", e.body) if isinstance(e.body, dict) else e.body
    print(f"HTTP {e.status_code}: {err}")
    sys.exit(2)
