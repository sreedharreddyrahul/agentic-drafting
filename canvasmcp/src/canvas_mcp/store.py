"""Persistence layer: the canvas store.

A SQLite-backed, append-only revision store. Documents have a chain of
immutable revisions; the head pointer moves forward, but revision rows are
never updated or deleted (append-only history, NFR-3).

Revision encoding is hybrid (OD-2): each edit stores a *delta* (a canonical
patchset vs its parent), while `create` and `revert` store a full *snapshot*
to bound reconstruction. Content at any revision is rebuilt by replaying
deltas from the nearest preceding snapshot.

Single-owner (NFR-4): one connection guarded by a lock. No concurrency tuning.
"""

import os
import sqlite3
import threading
from datetime import datetime, timezone

from . import patching
from .config import Settings
from .errors import (
    DocumentExists,
    DocumentNotFound,
    PatchRejected,
    RevisionNotFound,
    UserNotFound,
)
from .ids import ulid

SCHEMA = """
CREATE TABLE IF NOT EXISTS documents (
    id               TEXT PRIMARY KEY,
    name             TEXT UNIQUE NOT NULL,
    head_revision_id TEXT,
    created_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS revisions (
    id          TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id),
    parent_id   TEXT REFERENCES revisions(id),
    op          TEXT NOT NULL,   -- create | update | patch | revert
    summary     TEXT,
    author      TEXT,
    author_id   TEXT REFERENCES users(id),  -- FK to users; nullable (back-compat)
    created_at  TEXT NOT NULL,
    kind        TEXT NOT NULL,   -- snapshot | delta
    snapshot    TEXT,            -- full content when kind=snapshot
    delta       TEXT             -- serialized patchset vs parent when kind=delta
);

CREATE TABLE IF NOT EXISTS users (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    email      TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_participants (
    document_id  TEXT NOT NULL REFERENCES documents(id),
    user_id      TEXT NOT NULL REFERENCES users(id),
    joined_at    TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (document_id, user_id)
);
"""

# Migrations for stores created before these columns/tables existed. Each is
# idempotent (guarded by a column/table check) so re-runs never error. SQLite
# cannot add a column inside CREATE TABLE IF NOT EXISTS for an existing table,
# so revisions.author_id needs a guarded ALTER.
def _has_column(conn, table: str, column: str) -> bool:
    cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
    return column in cols


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


class CanvasStore:
    """SQLite-backed canvas store. Construct once; reuse across tools."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        parent = os.path.dirname(settings.store_path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        self._conn = sqlite3.connect(settings.store_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        self._conn.executescript(SCHEMA)
        # Idempotent migration: add revisions.author_id to pre-existing stores.
        if not _has_column(self._conn, "revisions", "author_id"):
            self._conn.execute(
                "ALTER TABLE revisions ADD COLUMN author_id TEXT REFERENCES users(id)"
            )
        self._conn.commit()

    # ------------------------------------------------------------------ helpers

    def _doc_by_name(self, name: str) -> sqlite3.Row:
        row = self._conn.execute(
            "SELECT * FROM documents WHERE name=?", (name,)
        ).fetchone()
        if row is None:
            raise DocumentNotFound(name)
        return row

    def _rev(self, revision_id: str) -> sqlite3.Row:
        row = self._conn.execute(
            "SELECT * FROM revisions WHERE id=?", (revision_id,)
        ).fetchone()
        if row is None:
            raise RevisionNotFound(revision_id)
        return row

    def _content_at(self, revision_id: str) -> str:
        """Rebuild content for a revision by replaying deltas from its
        nearest preceding snapshot (inclusive)."""
        chain: list[sqlite3.Row] = []
        cur: str | None = revision_id
        while cur is not None:
            row = self._rev(cur)
            chain.append(row)
            if row["kind"] == "snapshot":
                break
            cur = row["parent_id"]
        chain.reverse()
        content = chain[0]["snapshot"]
        for r in chain[1:]:
            content = patching.apply_patch(content, r["delta"])[0]
        return content

    def _head_id(self, doc_id: str) -> str | None:
        row = self._conn.execute(
            "SELECT head_revision_id FROM documents WHERE id=?", (doc_id,)
        ).fetchone()
        return row["head_revision_id"] if row else None

    def _head_content(self, doc_id: str) -> str | None:
        hid = self._head_id(doc_id)
        return None if hid is None else self._content_at(hid)

    def _append_revision(
        self,
        doc_id: str,
        op: str,
        kind: str,
        snapshot: str | None,
        delta: str | None,
        parent_id: str | None,
        summary: str | None,
        author: str | None,
        author_id: str | None = None,
    ) -> str:
        rid = ulid()
        self._conn.execute(
            "INSERT INTO revisions "
            "(id, document_id, parent_id, op, summary, author, author_id, "
            "created_at, kind, snapshot, delta) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (rid, doc_id, parent_id, op, summary, author, author_id, _now_iso(),
             kind, snapshot, delta),
        )
        self._conn.execute(
            "UPDATE documents SET head_revision_id=? WHERE id=?", (rid, doc_id)
        )
        self._conn.commit()
        return rid

    # ------------------------------------------------------------------- public

    def create_document(self, name: str, content: str,
                        summary: str | None = None, author: str | None = None,
                        author_id: str | None = None) -> dict:
        with self._lock:
            if self._conn.execute(
                "SELECT 1 FROM documents WHERE name=?", (name,)
            ).fetchone():
                raise DocumentExists(name)
            doc_id = ulid()
            self._conn.execute(
                "INSERT INTO documents (id, name, head_revision_id, created_at) "
                "VALUES (?, ?, ?, ?)",
                (doc_id, name, None, _now_iso()),
            )
            rid = self._append_revision(
                doc_id, "create", "snapshot", content, None, None,
                summary, author or self._settings.author_default, author_id,
            )
        return {"document_id": doc_id, "revision_id": rid}

    def get_document(self, name: str, revision_id: str | None = None) -> dict:
        with self._lock:
            doc = self._doc_by_name(name)
            rid = revision_id or doc["head_revision_id"]
            content = self._content_at(rid) if rid else ""
        return {"revision_id": rid, "content": content}

    def list_documents(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT d.id, d.name, d.head_revision_id AS head_revision_id, "
                "r.created_at AS updated_at "
                "FROM documents d LEFT JOIN revisions r ON r.id = d.head_revision_id "
                "ORDER BY d.created_at ASC"
            ).fetchall()
        return [dict(r) for r in rows]

    def update_document(self, name: str, content: str,
                        summary: str | None = None, author: str | None = None,
                        author_id: str | None = None) -> dict:
        with self._lock:
            doc = self._doc_by_name(name)
            old = self._head_content(doc["id"])
            # Canonical delta guarantees deterministic reconstruction (NFR-2):
            # the stored patch is derived from (parent, new), not the caller.
            delta = patching.make_patch(old or "", content) if old is not None else None
            kind = "snapshot" if old is None else "delta"
            snap = content if old is None else None
            rid = self._append_revision(
                doc["id"], "update", kind, snap, delta, doc["head_revision_id"],
                summary, author or self._settings.author_default, author_id,
            )
        return {"revision_id": rid}

    def apply_patch(self, name: str, search: str, replace: str,
                    summary: str | None = None, author: str | None = None,
                    author_id: str | None = None) -> dict:
        with self._lock:
            doc = self._doc_by_name(name)
            old = self._head_content(doc["id"]) or ""
            new = self._apply_search_replace(old, search, replace)
            delta = patching.make_patch(old, new)
            rid = self._append_revision(
                doc["id"], "patch", "delta", None, delta, doc["head_revision_id"],
                summary, author or self._settings.author_default, author_id,
            )
        return {"ok": True, "revision_id": rid, "applied": [True]}

    @staticmethod
    def _apply_search_replace(text: str, search: str, replace: str) -> str:
        """Replace `search` with `replace`, requiring exactly one match so the
        edit is unambiguous. 0 matches = the model's `search` doesn't appear
        (likely whitespace/line-ending drift); >1 = ambiguous, the model must
        include more surrounding context to pinpoint the location. Both reject
        cleanly with no revision created."""
        if not search:
            raise PatchRejected(message="apply_patch: `search` is empty.")
        occurrences = text.count(search)
        if occurrences == 0:
            raise PatchRejected(
                message=(
                    "apply_patch: `search` string not found in the document. "
                    "Re-read the document and copy the exact text (mind "
                    "whitespace and trailing newlines)."
                ),
            )
        if occurrences > 1:
            raise PatchRejected(
                message=(
                    f"apply_patch: `search` matched {occurrences} places. "
                    "Include more surrounding context so it matches exactly once."
                ),
            )
        return text.replace(search, replace)

    def list_revisions(self, name: str) -> list[dict]:
        with self._lock:
            doc = self._doc_by_name(name)
            rows = self._conn.execute(
                "SELECT id, parent_id, op, summary, author, created_at, kind "
                "FROM revisions WHERE document_id=? ORDER BY rowid DESC",
                (doc["id"],),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_revision(self, name: str, revision_id: str,
                     include_content: bool = False) -> dict:
        with self._lock:
            self._doc_by_name(name)  # ensure name exists
            r = self._rev(revision_id)
            out = {k: r[k] for k in
                   ("id", "parent_id", "op", "summary", "author", "created_at", "kind")}
            if include_content:
                out["content"] = self._content_at(revision_id)
        return out

    def diff(self, name: str, from_revision_id: str | None = None,
             to_revision_id: str | None = None) -> dict:
        with self._lock:
            doc = self._doc_by_name(name)
            to_id = to_revision_id or doc["head_revision_id"]
            to_row = self._rev(to_id)
            from_id = from_revision_id if from_revision_id is not None else to_row["parent_id"]
            a = "" if from_id is None else self._content_at(from_id)
            b = self._content_at(to_id)
            patch = patching.diff(a, b)
        return {"from_revision_id": from_id, "to_revision_id": to_id, "patch": patch}

    def revert(self, name: str, revision_id: str,
               summary: str | None = None, author: str | None = None,
               author_id: str | None = None) -> dict:
        with self._lock:
            doc = self._doc_by_name(name)
            content = self._content_at(revision_id)
            # Snapshot, not delta: restored content may be far from head,
            # and a snapshot keeps reconstruction cheap and exact.
            rid = self._append_revision(
                doc["id"], "revert", "snapshot", content, None, doc["head_revision_id"],
                summary, author or self._settings.author_default, author_id,
            )
        return {"revision_id": rid}

    # --------------------------------------------------------------- identity

    def register_user(self, name: str, email: str) -> dict:
        """Upsert a user by email: return the existing row if the email is
        taken, else create a new one. Returns {user_id, name, email}."""
        with self._lock:
            row = self._conn.execute(
                "SELECT id, name, email FROM users WHERE email=?", (email,)
            ).fetchone()
            if row is not None:
                return {"user_id": row["id"], "name": row["name"], "email": row["email"]}
            uid = ulid()
            self._conn.execute(
                "INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)",
                (uid, name, email, _now_iso()),
            )
            self._conn.commit()
            return {"user_id": uid, "name": name, "email": email}

    def _user(self, user_id: str) -> sqlite3.Row:
        row = self._conn.execute(
            "SELECT * FROM users WHERE id=?", (user_id,)
        ).fetchone()
        if row is None:
            raise UserNotFound(user_id)
        return row

    def join_session(self, name: str, user_id: str) -> dict:
        """Record that a user joined a document's session. Upserts
        session_participants: first join sets joined_at, re-joins update
        last_seen_at. Returns {user_id, name, joined_at}."""
        with self._lock:
            doc = self._doc_by_name(name)  # raises DocumentNotFound if absent
            self._user(user_id)            # raises UserNotFound if absent
            now = _now_iso()
            row = self._conn.execute(
                "SELECT joined_at FROM session_participants "
                "WHERE document_id=? AND user_id=?",
                (doc["id"], user_id),
            ).fetchone()
            if row is not None:
                joined_at = row["joined_at"]
                self._conn.execute(
                    "UPDATE session_participants SET last_seen_at=? "
                    "WHERE document_id=? AND user_id=?",
                    (now, doc["id"], user_id),
                )
            else:
                joined_at = now
                self._conn.execute(
                    "INSERT INTO session_participants "
                    "(document_id, user_id, joined_at, last_seen_at) VALUES (?, ?, ?, ?)",
                    (doc["id"], user_id, joined_at, now),
                )
            self._conn.commit()
        return {"user_id": user_id, "name": name, "joined_at": joined_at}

    def list_participants(self, name: str) -> list[dict]:
        """List the users who have ever joined a document's session, newest
        last_seen_at first."""
        with self._lock:
            doc = self._doc_by_name(name)
            rows = self._conn.execute(
                "SELECT u.id AS user_id, u.name, u.email, "
                "p.joined_at, p.last_seen_at "
                "FROM session_participants p JOIN users u ON u.id = p.user_id "
                "WHERE p.document_id=? ORDER BY p.last_seen_at DESC",
                (doc["id"],),
            ).fetchall()
        return [dict(r) for r in rows]