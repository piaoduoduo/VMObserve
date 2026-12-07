"""Filesystem and subprocess primitives shared by every experiment."""

import datetime as dt
from contextlib import contextmanager
from contextvars import ContextVar
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading
import time

_cancellation = ContextVar('vmobserve_cancellation', default=None)


@contextmanager
def cancellation_signals():
    event = threading.Event()
    token = _cancellation.set(event)
    previous = {}
    if threading.current_thread() is threading.main_thread():
        for sig in (signal.SIGINT, signal.SIGTERM):
            previous[sig] = signal.signal(sig, lambda *_: event.set())
    try:
        yield event
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
        _cancellation.reset(token)


def cancellation_requested():
    event = _cancellation.get()
    return event is not None and event.is_set()


def configured_wsl_distro():
    return os.getenv("VMOBSERVE_WSL_DISTRO", "").strip() or "Ubuntu"


def timestamp():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def run_id():
    return dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_json(path, value):
    """A viewer never sees a half-written JSON report."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def execute(argv, stdout, stderr, timeout, cwd=None, *, cancel_event=None, state_path=None, grace=4, heartbeat_stdin=False):
    """Retain raw bytes and supervise the whole process tree, including owner death."""
    result = {"command": [str(x) for x in argv], "started_at": timestamp(),
              "status": "running", "exit_code": None, "error": None}
    start = time.monotonic()
    event = cancel_event if cancel_event is not None else _cancellation.get()
    state_path = Path(state_path) if state_path else Path(stdout).with_name(Path(stdout).name + '.process.json')
    command = [sys.executable, '-u', str(Path(__file__).with_name('process_guard.py')),
               '--state', str(state_path.resolve()), '--timeout', str(timeout), '--grace', str(grace)]
    if heartbeat_stdin:
        command.append('--heartbeat-stdin')
    command += ['--', *map(str, argv)]
    with Path(stdout).open("wb") as out, Path(stderr).open("wb") as err:
        if event is not None and event.is_set():
            result.update(status='cancelled', error={'code': 'cancelled', 'message': 'Cancelled before process start'},
                          cleanup={'status': 'confirmed'}, finished_at=timestamp(), duration_seconds=0)
            return result
        try:
            proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=out, stderr=err, cwd=cwd,
                                    start_new_session=(os.name == 'posix'))
        except OSError as exc:
            result.update(status="failed", error={"code": "spawn_failed", "message": str(exc)}, cleanup={'status': 'confirmed'})
        else:
            try:
                sent = False
                while proc.poll() is None:
                    if event is not None and event.is_set() and not sent:
                        proc.stdin.write(b'cancelled\n')
                        proc.stdin.flush()
                        sent = True
                    time.sleep(.05)
                    if time.monotonic() - start > timeout + grace + 10:
                        raise subprocess.TimeoutExpired(command, timeout + grace + 10)
            except KeyboardInterrupt:
                try:
                    proc.stdin.write(b'cancelled\n')
                    proc.stdin.flush()
                    proc.wait(timeout=grace + 5)
                except (OSError, subprocess.TimeoutExpired):
                    proc.kill()
                    proc.wait()
            except (OSError, subprocess.TimeoutExpired):
                proc.kill()
                proc.wait()
                # A lost supervisor must never be called a confirmed cleanup.
            finally:
                try:
                    proc.stdin.close()
                except OSError:
                    pass
            try:
                state = read_json(state_path)
                if state.get('status') in ('starting', 'running', 'stopping'):
                    raise ValueError('supervisor did not finish cleanup')
                result.update(status=state['status'], exit_code=state.get('exit_code'),
                              cleanup=state.get('cleanup', {'status': 'pending'}), process=state)
                if state['status'] != 'completed':
                    result['error'] = {'code': state.get('reason') or 'process_exit',
                                       'message': state.get('error') or f"process {state['status']}; partial evidence retained"}
            except (OSError, ValueError, KeyError):
                result.update(status='failed', exit_code=proc.returncode, cleanup={'status': 'pending'},
                              error={'code': 'supervisor_lost', 'message': 'Process cleanup has not been confirmed'})
            if result.get('cleanup', {}).get('status') != 'confirmed' and event is not None:
                event.set()  # Do not start another compiler/probe with an unconfirmed predecessor.
    result.update(finished_at=timestamp(), duration_seconds=round(time.monotonic() - start, 3))
    return result
