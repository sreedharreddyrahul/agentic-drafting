# AgenticDrafting

An Anthropic-SDK agent that drives **CanvasMCP** (the versioned document canvas in
`../CanvasMCP`), fronted by a **Plate.js rich-text editor** that is two-way linked
to the canvas: you and the agent edit the same versioned markdown document.

The agent runs Anthropic's documented **manual agentic tool-use loop** with
streaming (`claude-opus-4-8`, adaptive thinking). At startup it connects to
CanvasMCP over stdio as an MCP client, **auto-discovers the canvas tools**, and
bridges each one straight to the model — no tool schema is duplicated here. Edits
the agent makes land on the real, append-only CanvasMCP revision store, and the
editor reloads to show them.

See `docs/REQUIREMENTS.md` for the spec and `docs/CHANGELOG.md` for iterations.

## Layout

- `server/` — Node + TS backend: MCP client + agent loop + SSE (`node:http`),
  plus `GET/POST /api/document` for the editor↔canvas bridge.
- `web/` — Vite + React + TS frontend: Plate editor (main) + agent chat &
  action timeline (right sidebar), styled with shadcn/ui on Tailwind v4.

## Run

```bash
npm install                         # installs both workspaces
export ANTHROPIC_API_KEY=...        # for api.anthropic.com
# (or use a compatible gateway: set ANTHROPIC_AUTH_TOKEN + ANTHROPIC_BASE_URL,
#  and MODEL=<gateway model id>). MODEL defaults to claude-opus-4-8.
npm run dev                         # backend :3000 + vite :5173 (proxies /api)
```

### Local gateway (no Anthropic key)

If you have a local Anthropic-compatible gateway (e.g. Ollama) on
`http://127.0.0.1:11434` that needs no auth:

```bash
npm run dev:local   # sets ANTHROPIC_BASE_URL=http://127.0.0.1:11434 MODEL=glm-5.2:cloud
```

Open http://localhost:5173. The editor loads immediately; a `session.md`
document is auto-created on the canvas. Type in the editor — it autosaves
(each save is a revision), and the **Save** button saves immediately. Ask the
agent in the sidebar e.g. *"Add a `## Testing` section with two bullets to the
document"* — the timeline shows thinking → tool calls → results → final text,
then the editor reloads with the agent's changes.

## Canvas store

The agent spawns `../CanvasMCP/.venv/bin/canvas-mcp` (overridable via
`CANVAS_MCP_COMMAND` / `CANVAS_MCP_ARGS`). CanvasMCP defaults its store to
`.canvasmcp/store.db` relative to the working directory; the backend runs from
the `server/` workspace, so the agent's isolated store lands at
**`server/.canvasmcp/store.db`** (gitignored) — kept separate from
`CanvasMCP/.canvasmcp/store.db` to honor CanvasMCP's single-owner constraint.
Point the agent at a different store with `CANVASMCP_STORE=<path>` (passed
through to the spawned server).

The session document name is `session.md` by default (overridable via
`SESSION_DOC`).

## Verify edits landed

```bash
CANVASMCP_STORE="$PWD/server/.canvasmcp/store.db" ../CanvasMCP/.venv/bin/python -c "
from canvas_mcp.config import load_settings
from canvas_mcp.store import CanvasStore
s = CanvasStore(load_settings())
print([d['name'] for d in s.list_documents()])
print(s.list_revisions('session.md'))
"
```

## Scripts

- `npm run dev` — both workspaces concurrently.
- `npm run dev:local` — `dev` against the local gateway (`MODEL=glm-5.2:cloud`).
- `npm run typecheck` — `tsc --noEmit` for both workspaces.
- `npm run build` — builds the frontend (and typechecks) + backend.