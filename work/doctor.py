"""Run the standalone environment diagnostic without starting an experiment."""
import sys
from pathlib import Path

if sys.version_info < (3, 10):
    sys.stderr.write("VMObserve 需要 Python 3.10 或更高版本，当前为 Python %d.%d.%d。\n" % sys.version_info[:3])
    raise SystemExit(1)

if sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from vmobserve.doctor.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
