"""Compatibility entry for the versioned experiment pipeline."""
import sys
from pathlib import Path

if sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from vmobserve.runner import main

if __name__ == "__main__":
    raise SystemExit(main())
