from .base import Selectors, SiteAdapter


class Claude(SiteAdapter):
    name = "claude"
    display = "Claude"
    home_url = "https://claude.ai/new"
    new_chat_url = "https://claude.ai/new"
    host_suffixes = ("claude.ai",)
    login_url_patterns = (r"claude\.ai/login", r"/login", r"/logout")

    # ---- SELECTORS ----
    SELECTORS = Selectors(
        input=["div.ProseMirror[contenteditable='true']", "div[contenteditable='true'][aria-label*='prompt']"],
        send_button=["button[aria-label='Send message']", "button[aria-label='Send Message']"],
        stop_button=["button[aria-label='Stop response']", "button[aria-label='Stop Response']"],
        assistant_message=["div.font-claude-response", "div.font-claude-message", "[data-is-streaming]"],
        logged_out=["button[data-testid='login-with-google']", "input[type='email']", "a[href*='/login']"],
        logged_in=["[data-testid='user-menu-button']", "button[data-testid='chat-menu-trigger']"],
        error_banner=["[data-testid='error-banner']"],
    )
