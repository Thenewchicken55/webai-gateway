from .base import Selectors, SiteAdapter


class Gemini(SiteAdapter):
    name = "gemini"
    display = "Gemini"
    home_url = "https://gemini.google.com/app"
    new_chat_url = "https://gemini.google.com/app"
    host_suffixes = ("gemini.google.com",)
    login_url_patterns = (r"accounts\.google\.com", r"/ServiceLogin", r"/signin")

    # ---- SELECTORS ----
    SELECTORS = Selectors(
        input=["rich-textarea div.ql-editor[contenteditable='true']", "div.ql-editor[contenteditable='true']",
               "div[contenteditable='true'][role='textbox']"],
        send_button=["button.send-button", "button[aria-label*='Send message']", "button[aria-label='Send']"],
        stop_button=["button[aria-label*='Stop']", "button.stop"],
        assistant_message=["model-response message-content", "message-content.model-response-text",
                           ".model-response-text"],
        logged_out=["a[href*='accounts.google.com/ServiceLogin']", "a[href*='accounts.google.com/signin']",
                    "a[aria-label^='Sign in']", "gem-button.mavatar-sign-in-button",
                    "a[data-test-id='sidenav-error-action-link']"],
        logged_in=["a[href*='accounts.google.com/SignOutOptions']", "a[aria-label^='Google Account']"],
    )
