# CanvasMCP

An MCP (Model Context Protocol) server exposing canvas-related tools.

Built with the official [`mcp`](https://pypi.org/project/mcp/) Python SDK and the
FastMCP high-level API. Dependency management via [Poetry](https://python-poetry.org),
Python version pinned with [pyenv](https://github.com/pyenv/pyenv) (`.python-version`).

## Requirements

- pyenv (with Python 3.13.x installed — see `.python-version`)
- Poetry 2.x

## Setup

```bash
# Match the pinned Python version
pyenv install 3.13.13   # if not already installed
pyenv local             # picks up .python-version

# Install dependencies (and this project in editable mode)
poetry install
```

## Run

The server speaks MCP over stdio — the standard transport for local servers:

```bash
poetry run canvas-mcp
# or
poetry run python -m canvas_mcp.server
```

## Project layout

```
CanvasMCP/
├── .python-version        # pyenv pin (3.13.13)
├── pyproject.toml         # Poetry / PEP 621 project metadata
├── poetry.lock            # locked dependency versions
├── README.md
└── src/
    └── canvas_mcp/
        ├── __init__.py
        └── server.py      # FastMCP server + tool definitions
```

## Lint

```bash
poetry run ruff check src
```