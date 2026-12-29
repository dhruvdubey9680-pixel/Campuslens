"""Shared environment and configuration helpers for CampusLens AI."""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = PROJECT_ROOT / ".env"


def load_project_env() -> None:
    """Safely load project .env variables without overriding explicit process env values."""
    if ENV_FILE.is_file():
        load_dotenv(ENV_FILE, override=False)


def env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    """Read a bounded integer from an environment variable with safe fallback."""
    raw = (os.getenv(name, "") or "").strip()
    try:
        value = int(raw) if raw else default
    except ValueError:
        value = default
    return max(minimum, min(value, maximum))


# Load .env immediately when backend modules are imported standalone (e.g., CLI or tests).
load_project_env()
