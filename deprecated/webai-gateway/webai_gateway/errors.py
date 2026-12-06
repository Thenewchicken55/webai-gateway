"""Error types. Each carries an HTTP status and an OpenAI-style error code."""


class GatewayError(Exception):
    status = 500
    code = "gateway_error"
    etype = "server_error"

    def __init__(self, message: str, site: str | None = None):
        super().__init__(message)
        self.message = message
        self.site = site


class NeedsLogin(GatewayError):
    status = 503
    code = "needs_login"
    etype = "webai_needs_login"


class NeedsHuman(GatewayError):
    """Captcha / bot-check / block / challenge. We never try to get past it."""
    status = 503
    code = "needs_human"
    etype = "webai_needs_human"


class RateLimited(GatewayError):
    """The site (or our own queue) says slow down. We do not retry or evade."""
    status = 429
    code = "rate_limited"
    etype = "rate_limit_error"


class QueueFull(RateLimited):
    code = "queue_full"


class ResponseTimeout(GatewayError):
    status = 504
    code = "response_timeout"
    etype = "timeout_error"


class AdapterError(GatewayError):
    """Selectors drifted / unexpected page state. Debug artifacts are saved."""
    status = 502
    code = "adapter_error"
    etype = "webai_adapter_error"


class Cancelled(GatewayError):
    status = 499
    code = "cancelled"
    etype = "cancelled"


class BadRequest(GatewayError):
    status = 400
    code = "invalid_request"
    etype = "invalid_request_error"
