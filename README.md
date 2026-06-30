# agentic-drafting

AgenticDrafting (Node/Vite live-collab editor driving CanvasMCP) + CanvasMCP
(Python FastMCP server with a versioned SQLite markdown store), containerized.

```
agentic-drafting/
  docker-compose.yml
  .env.example
  app/          # AgenticDrafting — npm workspaces (server + web), serves :3000
  canvasmcp/    # CanvasMCP — FastMCP HTTP on :8000 (internal), SQLite in a volume
```

## Run

```bash
docker compose build
docker compose up
```

Open http://localhost:3000 — first visit asks for name/email (registers an
identity), then drops you into the live Plate editor. Open the same URL in a
second browser for live multi-user editing (cursors + presence). Submitting an
agent prompt from the floating bottom bar streams its actions and applies edits
live to the shared doc; CanvasMCP persists each change as a versioned markdown
revision.

## How it's wired

- **app** (`app/Dockerfile`, multi-stage `node:22-slim`) builds `web/dist` +
  `server/dist` and runs `node server/dist/index.js` on :3000. It serves the UI,
  the `/api/*` routes, the `/api/chat` SSE stream, and the `/collaboration`
  WebSocket (Hocuspocus/Yjs) on the same port.
- **canvasmcp** (`canvasmcp/Dockerfile`, `python:3.13-slim`) runs
  `fastmcp run src/canvas_mcp/server.py --transport http --host 0.0.0.0 --port 8000`.
  Internal-only; the app reaches it at `http://canvasmcp:8000/mcp`.
- **SQLite** lives in the named volume `canvasmcp-data` mounted at `/data`
  (`CANVASMCP_STORE=/data/store.db`); it survives `docker compose down` and
  image rebuilds.
- **Model**: the app calls the local GLM/Ollama gateway on the Mac host via
  `http://host.docker.internal:11434` (`extra_hosts: host-gateway`). No API key
  is needed in this mode. To use real Anthropic instead, see `.env.example`.

## Notes

- The GLM/Ollama gateway must be running on the host for the app to reach the
  model.
- CanvasMCP's SQLite sessions live in server memory; restarting the canvasmcp
  container wipes live MCP sessions (the app's `CanvasClient` reconnects
  automatically on "Session not found"). Revisions on disk are retained by the
  volume.