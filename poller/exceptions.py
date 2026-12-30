from poller.redaction import safe_error


class SourceFetchError(Exception):
    def __init__(self, source: str, company_slug: str, message: str) -> None:
        self.source = source
        self.company_slug = company_slug
        self.message = safe_error(message)
        super().__init__(f"[{source}:{company_slug}] fetch failed: {self.message}")


class SourceParseError(Exception):
    def __init__(self, source: str, company_slug: str, message: str) -> None:
        self.source = source
        self.company_slug = company_slug
        self.message = safe_error(message)
        super().__init__(f"[{source}:{company_slug}] parse failed: {self.message}")


class HttpStatusError(SourceFetchError):
    """The site answered with an error status that retrying won't change (a 4xx)."""

    def __init__(self, source: str, company_slug: str, status: int, message: str) -> None:
        self.status = status
        super().__init__(source, company_slug, message)


class RateLimitedError(SourceFetchError):
    """A host kept answering 429, so this run stops asking it.

    Not a broken source: whatever it was fetching waits for the next run.
    """


class BotCheckError(SourceFetchError):
    """The site answered with a bot check (a Cloudflare challenge), not data.

    Only this board is refused; retrying does not help and we never try to get
    past the check, so the board fails this run and keeps its existing jobs.
    """
