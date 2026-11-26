from .base import Selectors, SiteAdapter


class DeepSeek(SiteAdapter):
    name = "deepseek"
    display = "DeepSeek"
    home_url = "https://chat.deepseek.com/"
    new_chat_url = "https://chat.deepseek.com/"
    host_suffixes = ("deepseek.com",)
    login_url_patterns = (r"/sign_in", r"/sign_up", r"/login")

    # ---- SELECTORS ----
    SELECTORS = Selectors(
        input=["textarea#chat-input", "textarea[placeholder*='Message']", "textarea"],
        send_button=[],  # the send control is an unlabeled div[role=button]; Enter is used
        stop_button=[],  # no stable stop selector known; completion = text stable for settle_s
        assistant_message=["div.ds-markdown", "div[class*='markdown']"],
        logged_out=["input[type='password']", "button[type='submit'][class*='login']", "a[href*='/sign_in']"],
        logged_in=[],
    )
