# Changelog

Record of iterations on the CanvasMCP specification and implementation.
Newest first. One entry per meaningful change.

## [Spec 0.1] — 2026-06-26
### Added
- Initial requirements draft (`docs/REQUIREMENTS.md`): purpose, scope,
  glossary, functional (FR-1..FR-14) and non-functional (NFR-1..NFR-7)
  requirements, proposed MCP tool surface, data model, versioning strategy.
- ADR 0001 evaluating patching/versioning libraries; proposes
  `diff-match-patch` + stdlib `sqlite3` + hybrid snapshot+delta encoding.
- Open decisions OD-1..OD-5 surfaced for confirmation before implementation.

### Pending (blocks implementation)
- Confirm OD-1 storage backend, OD-2 revision encoding, OD-3 patch input
  format, OD-4 store path, OD-5 revision id scheme.

## [Spec 0.2] — 2026-06-26
### Decisions
- Locked OD-1..OD-5 with the best-rated/maintained option for each (see
  REQUIREMENTS §10). ADR 0001 status → Accepted.
### Added (implementation)
- `diff-match-patch` direct dependency (only new third-party dep in v1).
- Layered package: `config`, `errors`, `ids` (dep-free ULID), `patching`
  (pure diff-match-patch wrappers), `store` (SQLite append-only revision store),
  `server` (9 MCP tools), `__main__`.
- Hybrid snapshot+delta revision encoding with deterministic reconstruction;
  append-only history (revisions never UPDATE/DELETE).
- Store dir `.canvasmcp/` gitignored; path overridable via `CANVASMCP_STORE`.
### Verified
- Smoke test passes: FR-1,2,3,5,6,7,8,9,11,12,13 (create, read head, read at
  revision, update, apply_patch, reject-bad-patch, revision count, list order,
  diff, revert, reopen reconstruction byte-stable).
- `ruff check src` clean; all 9 MCP tools register.

## Template for future entries
```
## [Spec x.y] — YYYY-MM-DD
### Added / Changed / Removed
- <what, and which FR-/NFR-/OD- ids it touches>
### Decisions
- <link to any new/updated ADR>
```
