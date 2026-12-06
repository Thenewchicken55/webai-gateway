from .base import Selectors, SiteAdapter


class ChatGPT(SiteAdapter):
    name = "chatgpt"
    display = "ChatGPT"
    home_url = "https://chatgpt.com/"
    new_chat_url = "https://chatgpt.com/"
    host_suffixes = ("chatgpt.com",)
    login_url_patterns = (r"/auth/login", r"/auth/", r"auth\.openai\.com")

    # ---- SELECTORS: fix here (or override in config/config.yaml: sites.chatgpt.selectors) ----
    SELECTORS = Selectors(
        input=["#prompt-textarea", "div.ProseMirror[contenteditable='true']",
               "textarea[name='prompt']", "textarea#mobile-composer-prompt"],
        send_button=["button[data-testid='send-button']", "button[aria-label='Send prompt']"],
        stop_button=["button[data-testid='stop-button']", "button[aria-label='Stop streaming']"],
        assistant_message=["div[data-message-author-role='assistant']"],
        logged_out=["[data-login-button]", "[data-testid='login-button']", "a[href*='/auth/login']", "button[data-testid='signup-button']"],
        logged_in=["[data-testid='profile-button']", "[data-testid='accounts-profile-button']"],
        error_banner=["[data-testid='error-banner']"],
    )
