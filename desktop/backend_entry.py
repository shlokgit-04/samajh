"""PyInstaller entry-point for the standalone Samajh desktop backend."""
from __future__ import annotations

import argparse
import os
import sys

import uvicorn

# Resolve bundled app/data/static whether frozen by PyInstaller or run directly.
if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    os.chdir(sys._MEIPASS)

from app.main import app  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "8000")))
    args = parser.parse_args()
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
