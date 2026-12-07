"""Private process supervisor. EOF from its owner also cancels the owned tree.

The same protocol is sent over SSH: an expiring stdin lease bounds cleanup even
when the connection silently disappears. No process is killed using a saved PID.
"""
import argparse
import ctypes
import json
import os
from pathlib import Path
import queue
import signal
import subprocess
import sys
import threading
import time


def save(path, value):
    temporary = path.with_name(path.name + f'.{os.getpid()}.tmp')
    temporary.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')
    temporary.replace(path)


class WindowsJob:
    """The gate stays closed until assignment, so no descendant can escape it."""
    def __init__(self, process):
        from ctypes import wintypes as w
        class Limits(ctypes.Structure):
            _fields_ = [('process_time', ctypes.c_int64), ('job_time', ctypes.c_int64),
                        ('flags', w.DWORD), ('min_ws', ctypes.c_size_t), ('max_ws', ctypes.c_size_t),
                        ('active', w.DWORD), ('affinity', ctypes.c_size_t), ('priority', w.DWORD), ('scheduling', w.DWORD)]
        class IO(ctypes.Structure):
            _fields_ = [(name, ctypes.c_uint64) for name in ('read_ops', 'write_ops', 'other_ops', 'read_bytes', 'write_bytes', 'other_bytes')]
        class Extended(ctypes.Structure):
            _fields_ = [('limits', Limits), ('io', IO), ('process_memory', ctypes.c_size_t),
                        ('job_memory', ctypes.c_size_t), ('peak_process', ctypes.c_size_t), ('peak_job', ctypes.c_size_t)]
        self.kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        self.kernel.CreateJobObjectW.restype = w.HANDLE
        self.kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, w.LPCWSTR]
        self.kernel.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
        self.kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
        self.kernel.TerminateJobObject.argtypes = [w.HANDLE, w.UINT]
        self.kernel.CloseHandle.argtypes = [w.HANDLE]
        self.handle = self.kernel.CreateJobObjectW(None, None)
        limits = Extended()
        limits.limits.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (not self.handle or not self.kernel.SetInformationJobObject(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits))
                or not self.kernel.AssignProcessToJobObject(self.handle, w.HANDLE(int(process._handle)))):
            self.close()
            raise ctypes.WinError(ctypes.get_last_error())

    def close(self):
        if getattr(self, 'handle', None):
            self.kernel.TerminateJobObject(self.handle, 130)
            self.kernel.CloseHandle(self.handle)
            self.handle = None


def live_group(group):
    # Zombies contain no executing code and cannot keep a pipe or mapping alive.
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit():
            continue
        try:
            fields = (entry / 'stat').read_text().rsplit(')', 1)[1].split()
            if int(fields[2]) == group and int(fields[3]) == group and fields[0] != 'Z':
                return True
        except (OSError, ValueError, IndexError):
            continue
    return False


def supervise(args):
    messages = queue.Queue()
    def read_control():
        try:
            pending = b''
            while True:
                chunk = os.read(sys.stdin.fileno(), 4096)
                if not chunk:
                    break
                pending += chunk
                while b'\n' in pending:
                    line, pending = pending.split(b'\n', 1)
                    messages.put(line.strip().decode('ascii', errors='replace'))
        except OSError:
            pass
        finally:
            messages.put('owner_exited')
    threading.Thread(target=read_control, daemon=True).start()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: messages.put('cancelled'))
    if hasattr(signal, 'SIGHUP'):
        signal.signal(signal.SIGHUP, lambda *_: messages.put('owner_exited'))
    state = dict(schema_version='vmobserve.process/v1', status='starting', guard_pid=os.getpid(),
                 owner_pid=os.getppid(), cleanup={'status': 'pending'})
    started = last_alive = time.monotonic()
    proc = job = None
    reason = None
    try:
        command = [sys.executable, '-u', str(Path(__file__).resolve()), '--child', *args.command]
        proc = subprocess.Popen(command, stdin=subprocess.PIPE, start_new_session=os.name == 'posix')
        if os.name == 'nt':
            job = WindowsJob(proc)
        state.update(status='running', target_pid=proc.pid)
        save(args.state, state)
        proc.stdin.write(b'start\n')
        proc.stdin.flush()
        next_heartbeat = 0
        while proc.poll() is None:
            now = time.monotonic()
            if args.timeout and now - started >= args.timeout:
                reason = 'timeout'
            if args.lease and now - last_alive >= args.lease:
                reason = 'lease_expired'
            while not messages.empty():
                message = messages.get_nowait()
                if message == 'alive':
                    last_alive = now
                elif message in ('cancelled', 'timeout', 'owner_exited'):
                    reason = message
            if reason:
                break
            if args.heartbeat_stdin and now >= next_heartbeat:
                try:
                    proc.stdin.write(b'alive\n')
                    proc.stdin.flush()
                except (BrokenPipeError, OSError):
                    pass
                next_heartbeat = now + 1
            time.sleep(.05)
        if reason:
            state.update(status='stopping', reason=reason)
            save(args.state, state)
            if args.heartbeat_stdin:
                try:
                    proc.stdin.close()  # Let the remote supervisor finish and return its receipt.
                except OSError:
                    pass
            elif os.name == 'posix' and proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
            elif os.name == 'nt' and job:
                job.close()
            try:
                proc.wait(timeout=args.grace)
            except subprocess.TimeoutExpired:
                pass
        code = proc.poll()
        if os.name == 'posix':
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait()
            deadline = time.monotonic() + 2
            while live_group(proc.pid) and time.monotonic() < deadline:
                time.sleep(.05)
            cleaned = not live_group(proc.pid)
        else:
            job.close()
            proc.wait(timeout=5)
            cleaned = True
        state.update(status='timeout' if reason == 'timeout' else 'cancelled' if reason else 'completed' if code == 0 else 'failed',
                     reason=reason, exit_code=code if code is not None else proc.returncode,
                     cleanup={'status': 'confirmed' if cleaned else 'pending'}, duration_seconds=round(time.monotonic() - started, 3))
    except Exception as exc:
        if proc:
            if os.name == 'posix':
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            else:
                if job:
                    job.close()
                proc.kill()
            proc.wait()
        state.update(status='failed', exit_code=None, error=f'{type(exc).__name__}: {exc}')
    finally:
        if job:
            job.close()
        if proc and proc.stdin and not proc.stdin.closed:
            try:
                proc.stdin.close()
            except OSError:
                pass
        save(args.state, state)
    return 124 if state['status'] == 'timeout' else 130 if state['status'] == 'cancelled' else (state.get('exit_code') or (0 if state['status'] == 'completed' else 1))


def main():
    if sys.argv[1:2] == ['--child']:
        if sys.stdin.buffer.readline() != b'start\n':
            return 130
        if os.name == 'posix':
            os.execvp(sys.argv[2], sys.argv[2:])
        return subprocess.call(sys.argv[2:], stdin=sys.stdin)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--timeout', type=float, default=0)
    parser.add_argument('--lease', type=float, default=0)
    parser.add_argument('--grace', type=float, default=4)
    parser.add_argument('--heartbeat-stdin', action='store_true')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.command[:1] == ['--']:
        args.command.pop(0)
    if not args.command:
        parser.error('missing command')
    return supervise(args)


if __name__ == '__main__':
    raise SystemExit(main())
