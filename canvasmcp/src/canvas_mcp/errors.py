"""Domain exceptions for CanvasMCP.

Defined once here so the store can raise typed errors and callers (the MCP
layer) can map them consistently without string matching.
"""


class DocumentNotFound(KeyError):
    def __init__(self, name: str) -> None:
        super().__init__(name)
        self.name = name


class DocumentExists(ValueError):
    def __init__(self, name: str) -> None:
        super().__init__(name)
        self.name = name


class RevisionNotFound(KeyError):
    def __init__(self, revision_id: str) -> None:
        super().__init__(revision_id)
        self.revision_id = revision_id


class UserNotFound(KeyError):
    def __init__(self, user_id: str) -> None:
        super().__init__(user_id)
        self.user_id = user_id


class PatchRejected(Exception):
    """A patch/edit could not be cleanly applied. No revision was created."""

    def __init__(
        self,
        results: list[bool] | None = None,
        failed: list[int] | None = None,
        message: str | None = None,
    ) -> None:
        self.results = results or []
        self.failed = failed or []
        super().__init__(
            message
            if message is not None
            else f"{len(self.failed)} of {len(self.results)} hunks failed to apply"
        )