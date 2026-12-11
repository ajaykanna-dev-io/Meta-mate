class DiscoveryError(Exception):
    """A safe, user-facing discovery failure. Never include credentials or raw responses."""

    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status
