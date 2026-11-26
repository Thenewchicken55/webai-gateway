"""Flatten an OpenAI `messages` array into one prompt string for a chat web UI.

The web UIs are driven as a fresh chat per request, so the whole history goes
in the single message. A lone user message is passed through verbatim.
"""
from __future__ import annotations

from .errors import BadRequest


def _content_to_text(content) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        raise BadRequest("message `content` must be a string or an array of parts")
    parts = []
    for p in content:
        if isinstance(p, str):
            parts.append(p)
        elif isinstance(p, dict):
            t = p.get("type")
            if t in ("text", "input_text"):
                parts.append(p.get("text", ""))
            elif t in ("image_url", "input_image", "image"):
                parts.append("[image omitted: not supported by webai-gateway]")
            else:
                parts.append(f"[{t or 'unknown'} part omitted]")
    return "\n".join(x for x in parts if x)


def flatten_messages(messages: list[dict]) -> str:
    if not messages or not isinstance(messages, list):
        raise BadRequest("`messages` must be a non-empty array")
    system: list[str] = []
    turns: list[tuple[str, str]] = []
    for m in messages:
        if not isinstance(m, dict):
            raise BadRequest("each item of `messages` must be an object")
        role = str(m.get("role") or "user").lower()
        text = _content_to_text(m.get("content")).strip()
        if m.get("tool_calls"):
            text = (text + "\n[assistant requested tool calls; tools are not supported]").strip()
        if role in ("system", "developer"):
            if text:
                system.append(text)
        elif role == "assistant":
            turns.append(("Assistant", text))
        elif role in ("tool", "function"):
            turns.append(("Tool result", text))
        else:
            turns.append(("User", text))
    if not turns and not system:
        raise BadRequest("no usable message content")
    if not turns:  # only a system message: treat as the user's message
        return "\n\n".join(system)
    if turns[-1][0] != "User":
        # last turn isn't from the user; still ask the model to continue
        turns.append(("User", "Please continue."))
    if not system and len(turns) == 1:
        return turns[0][1]

    out: list[str] = []
    if system:
        out.append("### Instructions (follow these for the whole conversation)\n" + "\n\n".join(system))
    history, last = turns[:-1], turns[-1]
    if history:
        out.append("### Conversation so far\n" + "\n\n".join(f"{r}: {t}" for r, t in history))
    out.append("### Current user message (reply to this as the assistant; "
               "do not repeat the labels above)\n" + last[1])
    return "\n\n".join(out)


def estimate_tokens(text: str) -> int:
    return max(1, len(text) // 4) if text else 0
