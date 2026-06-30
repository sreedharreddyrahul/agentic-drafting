# CanvasMCP — FastMCP server over HTTP (StreamableHTTP) on :8000.
#
# Runtime deps come from pyproject.toml (the `mcp` package provides the
# FastMCP API via `mcp.server.fastmcp`; `diff-match-patch` for patches). The
# `fastmcp` CLI used to launch the HTTP transport is NOT declared in pyproject
# (it is installed manually in dev), so it is installed here explicitly. SQLite
# is stdlib; the DB file lives at $CANVASMCP_STORE (a mounted volume).
FROM python:3.13-slim

WORKDIR /app

# Copy the project and install it (builds via the poetry-core backend declared
# in [build-system]) together with the fastmcp CLI. `pip install .` makes the
# `canvas_mcp` package importable, which `fastmcp run src/canvas_mcp/server.py`
# relies on for the file's absolute imports (canvas_mcp.config / .store).
COPY . .
RUN pip install --no-cache-dir . fastmcp

# SQLite store on a mounted volume (see docker-compose.yml: canvasmcp-data -> /data).
ENV CANVASMCP_STORE=/data/store.db

EXPOSE 8000

# HTTP transport, bound to 0.0.0.0 so the app container / host can reach it.
# --path defaults to /mcp/; the app posts to /mcp (matches the working dev URL).
CMD ["fastmcp", "run", "src/canvas_mcp/server.py", \
     "--transport", "http", "--host", "0.0.0.0", "--port", "8000"]