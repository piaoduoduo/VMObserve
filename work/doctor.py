"""Run the standalone environment diagnostic without starting an experiment."""
import sys
from pathlib import Path

if sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from vmobserve.doctor.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
