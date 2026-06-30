"""MCP tool surface.

A thin layer: each tool validates types and delegates to a single `CanvasStore`
instance. Domain logic lives in the store; this file only maps MCP calls to it.
"""

from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings

# Absolute imports (not relative) so this file can also be executed directly as
# a script by `fastmcp run src/canvas_mcp/server.py`, which has no package
# context. Other modules keep relative imports — they are only ever imported,
# never run as scripts.
from canvas_mcp.config import APP_NAME, load_settings
from canvas_mcp.store import CanvasStore

# FastMCP auto-enables DNS-rebinding protection (allowing only localhost) when
# constructed with its default host (127.0.0.1). `fastmcp run --host 0.0.0.0`
# later rebinds the socket but does NOT relax this allowlist.
#
# Under Apple Containers the app reaches this server by its dynamic container
# IP (e.g. 192.168.64.4:8000) — there is no inter-container DNS, so the request
# Host header is an IP, not the service name `canvasmcp`, and the IP changes on
# each recreate. The allowlist matcher only accepts exact hosts or a literal
# `host:*` (no subnet wildcard), so it can't express "any container-network IP".
# This server is internal-only (never published to the host), so DNS-rebinding
# protection adds friction without real benefit here. Disable it; the localhost
# allowlist below is kept so `dev:local` still works if protection is re-enabled.
mcp = FastMCP(
    APP_NAME,
    transport_security=TransportSecuritySettings(
        enable_dns_rebinding_protection=False,
        allowed_hosts=["127.0.0.1:*", "localhost:*", "[::1]:*", "canvasmcp:*"],
        allowed_origins=[
            "http://127.0.0.1:*",
            "http://localhost:*",
            "http://[::1]:*",
            "http://canvasmcp:*",
        ],
    ),
)
_store = CanvasStore(load_settings())


@mcp.tool()
def create_document(name: str, content: str,
                    summary: str | None = None, author: str | None = None,
                    author_id: str | None = None) -> dict:
    """Create a new document with initial content (creates revision 0).

    Args:
        name: Unique document name, e.g. "notes.md".
        content: Initial text content.
        summary: Optional short note describing the creation.
        author: Optional author/agent display name.
        author_id: Optional user id (FK to users) stamping the revision.

    Returns:
        {"document_id", "revision_id"} for the created revision 0.
    """
    return _store.create_document(name, content, summary, author, author_id)


@mcp.tool()
def get_document(name: str, revision_id: str | None = None) -> dict:
    """Get a document's content.

    Args:
        name: Document name.
        revision_id: If given, read content at that revision; otherwise head.

    Returns:
        {"revision_id", "content"}.
    """
    return _store.get_document(name, revision_id)


@mcp.tool()
def list_documents() -> list[dict]:
    """List all documents with their current head revision and last update."""
    return _store.list_documents()


@mcp.tool()
def update_document(name: str, content: str,
                    summary: str | None = None, author: str | None = None,
                    author_id: str | None = None) -> dict:
    """Replace a document's full content, producing a new revision.

    Returns {"revision_id"}.
    """
    return _store.update_document(name, content, summary, author, author_id)


@mcp.tool()
def apply_patch(name: str, search: str, replace: str,
                summary: str | None = None, author: str | None = None,
                author_id: str | None = None) -> dict:
    """Apply a targeted search/replace edit to the document head.

    `search` must occur EXACTLY ONCE in the current document content: include
    enough surrounding context (a full line or two) so it matches uniquely. If
    it matches 0 or >1 times, no revision is created and the failure is
    reported — re-read the document and adjust `search`. `replace` is the exact
    text to substitute. For large rewrites, prefer `update_document`.

    Returns {"ok", "revision_id", "applied": [true]} on success.
    Raises PatchRejected (no revision created) if `search` doesn't match once.
    """
    return _store.apply_patch(name, search, replace, summary, author, author_id)


@mcp.tool()
def list_revisions(name: str) -> list[dict]:
    """List a document's revisions, newest first (metadata only)."""
    return _store.list_revisions(name)


@mcp.tool()
def get_revision(name: str, revision_id: str,
                 include_content: bool = False) -> dict:
    """Get a single revision's metadata, optionally its rebuilt content."""
    return _store.get_revision(name, revision_id, include_content)


@mcp.tool()
def diff(name: str, from_revision_id: str | None = None,
         to_revision_id: str | None = None) -> dict:
    """Compute a patchset between two revisions.

    Args:
        name: Document name.
        from_revision_id: Start revision; defaults to to_revision's parent.
        to_revision_id: End revision; defaults to head.

    Returns:
        {"from_revision_id", "to_revision_id", "patch"}.
    """
    return _store.diff(name, from_revision_id, to_revision_id)


@mcp.tool()
def revert(name: str, revision_id: str,
           summary: str | None = None, author: str | None = None,
           author_id: str | None = None) -> dict:
    """Restore a document's head to the content of a prior revision.

    Creates a NEW revision (history is append-only); the prior revision is not
    deleted. Returns {"revision_id"}.
    """
    return _store.revert(name, revision_id, summary, author, author_id)


@mcp.tool()
def register_user(name: str, email: str) -> dict:
    """Register or look up a user by email (upsert).

    If the email already exists, the existing user is returned unchanged
    (so re-joining from a new browser yields the same user_id). Otherwise a
    new user row is created with a fresh ULID id.

    Args:
        name: Display name for the user.
        email: Unique email identifying the user.

    Returns:
        {"user_id", "name", "email"}.
    """
    return _store.register_user(name, email)


@mcp.tool()
def join_session(name: str, user_id: str) -> dict:
    """Record that a user joined a document's live session (upsert).

    Validates that the document `name` and `user_id` exist. On first join a
    `session_participants` row is created (joined_at set); on re-join only
    last_seen_at is updated. Live presence itself is ephemeral (Yjs awareness);
    this records membership history + last-seen.

    Returns:
        {"user_id", "name", "joined_at"}.
    """
    return _store.join_session(name, user_id)


@mcp.tool()
def list_participants(name: str) -> list[dict]:
    """List the users who have ever joined a document's session.

    Returns one row per user (newest last_seen_at first):
    {"user_id", "name", "email", "joined_at", "last_seen_at"}.
    """
    return _store.list_participants(name)


def main() -> None:
    """Entry point for the `canvas-mcp` console script and `python -m`."""
    mcp.run()


if __name__ == "__main__":
    main()