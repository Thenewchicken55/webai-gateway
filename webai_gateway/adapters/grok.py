from .base import Selectors, SiteAdapter


class Grok(SiteAdapter):
    name = "grok"
    display = "Grok"
    home_url = "https://grok.com/"
    new_chat_url = "https://grok.com/"
    host_suffixes = ("grok.com",)
    login_url_patterns = (r"/sign-in", r"/sign-up", r"accounts\.x\.ai", r"x\.com/i/flow/login")

    # ---- SELECTORS ----
    SELECTORS = Selectors(
        input=["textarea[aria-label*='Ask']", "div.tiptap.ProseMirror[contenteditable='true']", "main textarea", "textarea"],
        send_button=["button[type='submit'][aria-label*='Submit']", "button[type='submit']"],
        stop_button=["button[aria-label*='Stop']", "button[aria-label='Stop model response']"],
        assistant_message=["div.message-bubble div.response-content-markdown", "div.response-content-markdown",
                           "div.message-bubble"],
        logged_out=["a[href*='/sign-in']", "a[href*='/sign-up']"],
        logged_in=["[data-sidebar] [data-testid='user-menu']", "button[aria-label*='Account']", "button[aria-label*='account']"],
    )
