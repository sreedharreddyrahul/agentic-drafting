"""Central configuration.

All tunable settings and environment-variable knobs live here. Other modules
import from this file rather than reading `os.environ` themselves, so config
has exactly one source of truth.
"""

import os
from dataclasses import dataclass

APP_NAME = "CanvasMCP"


@dataclass(frozen=True)
class Settings:
    """Resolved configuration for the server + store."""

    store_path: str
    author_default: str


def default_store_path() -> str:
    return os.path.join(".canvasmcp", "store.db")


def load_settings() -> Settings:
    """Build Settings from the environment (with sane defaults)."""
    store_path = os.environ.get("CANVASMCP_STORE", default_store_path())
    author_default = os.environ.get("CANVASMCP_AUTHOR", "agent")
    return Settings(store_path=store_path, author_default=author_default)