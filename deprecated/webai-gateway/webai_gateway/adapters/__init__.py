from .base import Selectors, SiteAdapter  # noqa
from .chatgpt import ChatGPT
from .claude import Claude
from .deepseek import DeepSeek
from .gemini import Gemini
from .grok import Grok

REGISTRY = {c.name: c for c in (ChatGPT, Gemini, Claude, Grok, DeepSeek)}
