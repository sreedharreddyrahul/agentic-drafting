# ADR 0001 — Patching and versioning libraries

- **Date:** 2026-06-26
- **Status:** Proposed (depends on OD-1/OD-2 confirmation in REQUIREMENTS §10)
- **Context:** CanvasMCP v1 needs to (a) apply patches to text documents and
  (b) store an append-only trail of revisions from which any version can be
  reconstructed. Constraints: single-owner (no concurrency), plain text,
  minimal deps, best-effort patch tolerance for LLM-generated patches.

## Considered

### Patching
- **diff-match-patch** ([PyPI](https://pypi.org/project/diff-match-patch/),
  [repo](https://github.com/google/diff-match-patch)) — Google's Myers-diff +
  Bitap fuzzy matching. Pure Python, Apache-2.0, ~4M downloads/mo. Original
  repo archived Aug 2024; actively maintained fork at
  [dmsnell/diff-match-patch](https://github.com/dmsnell/diff-match-patch).
  `patch_apply` returns `(new_text, [bool per hunk])` — best-effort, tolerates
  context drift. Exact fit for LLM patches.
- **Unified-diff hand-rolling** — tempting (stdlib `difflib`) but no fuzzy apply
  and no proven patch-application robustness. Rejected for v1.

### Versioning / revision trail
- **stdlib `sqlite3`** — transactional, no dep, ACID-enables the append-only
  invariant (NFR-3). Fine for single-owner.
- **Filesystem vault** (one `.md` + sidecar history dir per doc) — simplest to
  inspect by eye, worse at enforcing integrity + querying revisions.

### Adjacent (deferred)
- **reconcile-text** ([PyPI](https://pypi.org/project/reconcile-text/)) — 3-way
  merge w/o conflict markers, Rust core. Only useful with branching/divergence
  (out of scope v1). Revisit if OD branches are added.
- **pycrdt** ([repo](https://github.com/y-crdt/pycrdt)) / **automerge-py**
  ([repo](https://github.com/automerge/automerge-py)) — CRDTs for multi-client
  concurrent merge. Justified only for collaboration (out of scope v1).
- **richtextpy** ([repo](https://github.com/kochelkaster/richtextpy)) — rich-text
  OT (Quill deltas). Plain text only in v1.

## Decision (proposed)

- **Adopt `diff-match-patch`** for patch generation and application.
- **Adopt stdlib `sqlite3`** as the canvas store (pending OD-1).
- **Use hybrid snapshot+delta** revision encoding (pending OD-2): delta per edit,
  snapshot at `create`, `revert`, and every K revisions / size threshold.
- **Defer** reconcile-text, pycrdt/automerge-py, richtextpy — recorded so we
  don't re-research; revisit when scope expands.

## Consequences

- One new third-party dep (`diff-match-patch`). Storage adds none.
- Reconstruction cost = distance to nearest preceding snapshot; bounded by the
  snapshot policy.
- Append-only invariant is enforced by sqlite transactions + never issuing
  UPDATE/DELETE on the `revisions` table.
- Migration to a richer model (CRDT/branching) later is additive, not breaking:
  we can layer reconciliation/CRDT on top of the linear trail.