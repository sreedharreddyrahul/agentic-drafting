# CanvasMCP — Requirements

> **Status:** Draft v0.1 — proposed, awaiting confirmation of Open Decisions (§10).
> Living document. Each iteration updates the changelog (`docs/CHANGELOG.md`).
> Requirements are numbered for stable traceability (`FR-x`, `NFR-x`); IDs are
> not reused. When a requirement changes, bump its version and note it in the
> changelog rather than deleting the ID.

## 1. Purpose & vision

CanvasMCP is an MCP server that exposes a **self-owned document "canvas"** — a
versioned text-editing surface — to an LLM agent. The agent can create and
update documents, apply patches, inspect any past version, and walk the full
trail of edits.

We build the canvas ourselves; we own storage, patching, and versioning. There
is no external canvas system to integrate with.

**Core capabilities (the original idea):**
- Updating documents (full-replace content edits).
- Applying patches (diff/patch edits to existing content).
- Versioning content (every change produces a recoverable version).
- Trail of edits / revisions (auditable history of what changed, when, how).

## 2. Scope

**In scope (v1):**
- A single-agent, sequential-edit document store. One process owns the canvas.
- Plain-text / markdown documents.
- Linear revision history (no branches, no concurrent merges).
- Patch generation and application over text.
- Checkout of any historical revision.
- Basic revision metadata (id, parent, timestamp, author/agent, operation kind,
  summary).

**Out of scope (v1, revisit later):**
- Multi-client concurrent collaboration and conflict resolution (CRDT/OT).
- Branching, forking, or 3-way merge of divergent revisions.
- Rich-text / formatted document models (Quill deltas, etc.).
- Attachments, binary blobs, or non-text content.
- Networked/multi-process storage backends (only local persistence).
- Authentication / multi-tenant isolation.

## 3. Glossary

| Term | Meaning |
|------|---------|
| **Document** | A named, versioned unit of text content (e.g. `notes.md`). |
| **Revision** | An immutable record of one change to a document. Has an id and a parent. |
| **Head** | The latest revision of a document. |
| **Patch** | A serialized diff (diff-match-patch patchset) that transforms one revision's content into the next. |
| **Snapshot** | The full text content stored at a revision. |
| **Delta** | The incremental patch stored between a revision and its parent. |
| **Operation** | The kind of change: `create`, `update`, `patch`, `revert`. |
| **Canvas store** | The persistence backend holding documents + revisions. |

## 4. Functional requirements

### Document lifecycle
- **FR-1 Create document.** A caller can create a new document with an initial
  content, producing revision 0.
- **FR-2 Read document.** A caller can read the current (head) content of a
  document.
- **FR-3 Read at revision.** A caller can read a document's content as it was
  at any specified revision.
- **FR-4 List documents.** A caller can list all documents and their current
  head revision id.

### Editing
- **FR-5 Update content (full replace).** A caller can set a document's content
  to a new full text, producing a new revision.
- **FR-6 Apply patch.** A caller can supply a patch (serialized patchset or a
  `{search, replace}`/unified-diff form — TBD in §10) to transform the head
  content, producing a new revision. Patch application is best-effort; the
  result and per-hunk success are returned.
- **FR-7 Reject failed patches.** If a patch cannot be cleanly applied, no
  revision is created and the failure (which hunks failed) is returned.

### Versioning & trail
- **FR-8 Revision trail.** Every successful mutating operation (create, update,
  patch, revert) appends exactly one revision linked to its parent.
- **FR-9 List revisions.** A caller can list revisions of a document, newest
  first, with metadata (id, parent, timestamp, op kind, summary).
- **FR-10 Get revision metadata.** A caller can fetch a single revision's
  metadata without its full content.
- **FR-11 Diff between revisions.** A caller can request a diff (patch) between
  any two revisions of the same document (defaults to a revision vs its parent).
- **FR-12 Revert / restore.** A caller can restore a document's head to the
  content of a prior revision, producing a *new* revision (history is
  append-only; the prior revision is not deleted).

### Integrity
- **FR-13 Reconstruct any revision.** The content of any revision can be
  reconstructed deterministically from the store (via snapshot or delta replay).
- **FR-14 Parent linkage integrity.** Every revision references a valid parent
  (except revision 0, whose parent is null).

## 5. Non-functional requirements

- **NFR-1 Local-only.** No network required. Persistence is a local file
  (SQLite DB or a managed directory) under a configurable path.
- **NFR-2 Deterministic reconstruction.** Given the same store, reconstructing
  a revision yields byte-identical content.
- **NFR-3 Append-only history.** Revisions are never mutated or deleted;
  "revert" creates new revisions. Enforced at the store layer.
- **NFR-4 Single-owner.** No concurrency controls in v1; the server assumes a
  single agent/process owning the canvas. (Corollary of §2 out-of-scope.)
- **NFR-5 Minimal dependencies.** v1 adds one third-party library
  (`diff-match-patch`) on top of the MCP SDK. Storage uses the stdlib
  (`sqlite3`) or the filesystem. No framework creep.
- **NFR-6 Observable operations.** Each mutation records author/agent id and an
  ISO-8601 UTC timestamp.
- **NFR-7 Fuzzy patch tolerance.** Patch application tolerates minor
  whitespace/context drift (best-effort) characteristic of LLM-generated patches.

## 6. MCP tool surface (proposed)

Maps requirements → `@mcp.tool` functions. Names are provisional.

| Tool | Maps to | Sketch |
|------|---------|--------|
| `create_document(name, content)` | FR-1 | returns `{doc_id, revision_id}` |
| `get_document(name, revision_id?)` | FR-2, FR-3 | returns content (head or given rev) |
| `list_documents()` | FR-4 | returns `[{name, head_revision_id, updated_at}]` |
| `update_document(name, content, summary?)` | FR-5 | returns new revision id |
| `apply_patch(name, patch, summary?)` | FR-6, FR-7 | returns `{revision_id, applied:[bool], ok}` |
| `list_revisions(name)` | FR-9 | returns metadata list |
| `get_revision(name, revision_id)` | FR-10 | returns metadata + optional content |
| `diff(name, from_rev?, to_rev?)` | FR-11 | returns serialized patchset |
| `revert(name, revision_id, summary?)` | FR-12 | returns new revision id |

## 7. Data model (proposed)

```
documents
  id            TEXT PRIMARY KEY        # stable doc id
  name          TEXT UNIQUE NOT NULL     # human name, e.g. "notes.md"
  head_revision_id TEXT                  # FK -> revisions.id
  created_at    TEXT                     # ISO-8601 UTC

revisions
  id            TEXT PRIMARY KEY        # e.g. ULID / uuid
  document_id   TEXT NOT NULL REFERENCES documents(id)
  parent_id     TEXT REFERENCES revisions(id)  # null for revision 0
  op            TEXT NOT NULL           # create|update|patch|revert
  summary       TEXT                    # short human note
  author        TEXT                    # agent id
  created_at    TEXT NOT NULL           # ISO-8601 UTC
  kind          TEXT NOT NULL           # snapshot|delta
  snapshot      TEXT                    # full content (when kind=snapshot)
  delta         TEXT                    # serialized patchset vs parent (when kind=delta)
```

Content of a `delta` revision is reconstructed by replaying deltas from the most
recent preceding snapshot to the target revision (see §8).

## 8. Storage & versioning strategy (proposed — confirm)

Two viable strategies, evaluated in ADR 0001:

1. **Snapshot-per-revision** — store full content every revision. O(1) checkout,
   O(n) storage. Trivial; wasteful for large docs / long histories.
2. **Hybrid (recommended)** — store a **delta** (diff-match-patch patchset
   relative to parent) for each edit, plus a periodic **snapshot** every K
   revisions (or when cumulative replay exceeds a size threshold) to bound
   reconstruction cost. O(1) per-edit storage, O(distance-to-snapshot) checkout.

**Recommended default:** hybrid (strategy 2), with snapshots forced on `create`
(rev 0) and `revert` (restoring old content is rarely near a recent snapshot).

## 9. Library evaluation (summary)

Full evaluation: `docs/decisions/0001-patching-and-versioning-libraries.md`.

| Need | Candidate | Verdict |
|------|-----------|---------|
| Patch gen + apply (text) | [diff-match-patch](https://pypi.org/project/diff-match-patch/) (Google; maintained fork) | **Adopt.** Mature, pure-Python, best-effort fuzzy application — ideal for LLM patches. |
| Revision storage | stdlib `sqlite3` | **Adopt.** No dep; transactional; fine for single-owner. |
| 3-way merge / conflict resolution | [reconcile-text](https://pypi.org/project/reconcile-text/) | Defer — only needed for branching (out of scope v1). |
| CRDT collaborative editing | [pycrdt](https://pypi.org/project/pycrdt/) / [automerge-py](https://github.com/automerge/automerge-py) | Defer — only justified for multi-client concurrency (out of scope v1). |
| Rich-text OT (Quill deltas) | [richtextpy](https://github.com/kochelkaster/richtextpy) | Defer — v1 is plain text only. |

## 10. Open decisions (need your call before implementation)

> **Resolved 2026-06-26** — went with the best-rated/maintained option for each;
> see ADR 0001 (status: Accepted) and the Spec 0.2 changelog entry.

- **OD-1 Storage backend.** ✅ **SQLite** (stdlib `sqlite3`).
- **OD-2 Revision encoding.** ✅ **Hybrid snapshot+delta** (snapshot on
  `create`/`revert`, delta on `update`/`patch`).
- **OD-3 Patch input format.** ✅ **diff-match-patch serialized patchset** only.
  Deltas are re-canonicalized internally from `(parent, new)` to guarantee
  deterministic reconstruction (NFR-2); `{search,replace}` / unified-diff
  inputs deferred to a future iteration.
- **OD-4 Default store path.** ✅ **Project-local `./.canvasmcp/store.db`**,
  overridable via `CANVASMCP_STORE`; gitignored.
- **OD-5 Revision id scheme.** ✅ **ULID** (in-house, dep-free). Exact
  chronological ordering uses SQLite's insertion `rowid` — same-millisecond
  ULIDs fall back to randomness and aren't reliably string-sorted.

## 11. Acceptance criteria (per requirement, to be expanded per iteration)

Each FR gets a runnable check before it is marked implemented. Draft form:

- FR-1: `create_document("a", "x")` → returns rev 0; store has one document.
- FR-3: after `update` then `get_document("a", rev0)` → returns `"x"`.
- FR-6: `apply_patch` to `"hello"` making `"hello!"` → new rev; `ok=true`.
- FR-7: `apply_patch` whose hunk doesn't match → no new rev; returns failed hunks.
- FR-8: every mutation increments revision count by exactly 1.
- FR-12: `revert` to rev0 → head equals rev0 content AND revision count grew by 1.
- FR-13: close + reopen store, reconstruct arbitrary rev → byte-identical.
- NFR-2: same store → reconstruction is byte-stable across runs.

(A full test matrix lands with the implementation iteration.)
