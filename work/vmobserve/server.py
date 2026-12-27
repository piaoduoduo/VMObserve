"""Loopback-only workbench. Read-only replay and one bounded live job at a time."""
import argparse
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import platform
from pathlib import Path
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlparse

from .common import configured_wsl_distro, execute, read_json, run_id, timestamp, write_json
from .cow import COW_CHOICES
from .export import csv_text, demand_pair_csv, demand_process_evidence, html_text
from .replay import load_run, read_evidence, recorded_environment, safe_child, validate_manifest
from .runner import WORK
from .systems import LABS
from .jobs import ACTIVE, ServiceLease
from .student_sandbox import student_command, validate_submission

WEB = Path(__file__).parent / "web"


class WorkbenchHTTPServer(ThreadingHTTPServer):
    # A replay page imports many ES modules in parallel, including on a return from /lesson.
    request_queue_size = 64


WEB_PAGES = {
    "/": "index.html", "/lesson": "lesson.html", "/practice-review": "practice-review.html", "/favicon.svg": "favicon.svg",
    **{"/" + name: name for name in (
        "app.js", "ui.js", "course-views.js", "memory-views.js", "pagemap-view.js", "code-trace.js", "featured-pagemap.js",
        "sequence-view.js", "evidence-view.js", "curriculum.js",
        "experiment-flow.js", "replay-notes.js", "notes-store.js",
        "notes-library.js", "learning-report.js", "comparison-data.js", "replay-comparison.js",
        "lesson.js", "student-design.js", "student-trace.js", "worksheet-archive.js", "practice-data.js", "practice-review.js", "style.css",
    )},
}


def sequence_missing_tools(executor):
    # Local checks cannot establish what is installed in a remote guest.
    if executor != 'local' or platform.system() != 'Linux':
        return []
    return [tool for tool in ('gcc', 'strace') if not shutil.which(tool)]


def default_executor():
    if platform.system() == "Windows" and (WORK / "openeuler-vm/experiment.qcow2").is_file():
        return "openeuler-vm"
    return "local"


def experiment_args(mode, pattern="sparse", cow_fraction="all", group4_task="all", mib=16):
    if isinstance(mode, str) and mode.startswith("lab-") and mode[4:] in LABS:
        return ["--suite", "systems", "--lab", mode[4:], "--repeats", "1"]
    if pattern not in ("sparse", "full") or cow_fraction not in COW_CHOICES:
        raise ValueError("unknown access pattern or COW fraction")
    if group4_task not in ("all", "4.1", "4.2", "4.3", "4.4"):
        raise ValueError("unknown group4 task")
    if mode == "sequence":
        return ["--suite", "sequence", "--repeats", "1"]
    if mode in ("demand512", "stack"):
        return ["--suite", mode, "--repeats", "1", "--timeout", "120"]
    if mode == "lesson-cow":
        if mib not in (16, 64) or cow_fraction == "all":
            raise ValueError("请选择一个区域大小和一个改写比例")
        return ["--suite", "baseline", "--baseline-mib", str(mib), "--cow-fraction", cow_fraction, "--repeats", "1"]
    if mode in ("layout", "course"):
        return ["--suite", mode]
    options = {
        "complete": [],
        "student": ["--suite", "course", "--course-code", "student"],
        "cow": ["--suite", "baseline", "--cow-fraction", cow_fraction],
        "group3": ["--suite", "group3", "--timeout", "120"],
        "demand512-thp": ["--suite", "demand512-thp", "--timeout", "120"],
        "demand512-thp-allow": ["--suite", "demand512-thp", "--thp-process", "allow", "--timeout", "120"],
        "demand512-thp-disable": ["--suite", "demand512-thp", "--thp-process", "disable", "--timeout", "120"],
        "group4": ["--suite", "group4", "--group4-task", group4_task, "--timeout", "120"],
        "lesson-thp": ["--suite", "thp", "--pattern", pattern, "--repeats", "1"],
        "policy": ["--suite", "thp", "--thp", "on", "--thp-process", "pair", "--pattern", pattern, "--repeats", "1"],
        "recheck": ["--repeats", "1", "--pattern", pattern],
        "policy-recheck": ["--repeats", "1", "--pattern", pattern, "--recheck-kind", "process"],
    }
    if mode not in options:
        raise ValueError("unknown execution mode")
    return options[mode]


class Workbench:
    def __init__(self, executor, roots=None, run_dirs=(), jobs_root=None):
        self.executor = executor
        self.roots = roots if roots is not None else {"openeuler": WORK / "openeuler-vm/guest-runs", "local": WORK / "runs",
                                                       "example": WORK.parent / "examples"}
        self.external_runs = {}
        for folder in run_dirs:
            folder = Path(folder).resolve()
            if not folder.exists():
                raise ValueError(f"外部运行目录不存在：{folder}")
            if not folder.is_dir():
                raise ValueError(f"不是有效的运行目录：{folder}")
            if not safe_child(folder, "report.json").is_file():
                raise ValueError(f"运行目录中没有 report.json：{folder}")
            if self.external_runs.setdefault(folder.name, folder) != folder:
                raise ValueError(f"外部运行目录名称重复：{folder.name}")
        self.token = secrets.token_urlsafe(32)
        self.lock = threading.Lock()
        self.job = None
        self.jobs_root = Path(jobs_root) if jobs_root is not None else WORK.parent / 'output/server-jobs'
        self.cancel_event = threading.Event()
        self.worker = None
        self.closing = False

    def catalog(self):
        groups = [(group, root, sorted(root.glob("*"), reverse=True)) for group, root in self.roots.items()]
        groups.extend(("external", directory.parent, (directory,)) for directory in self.external_runs.values())
        items = []
        for group, root, entries in groups:
            for entry in entries:
                try:
                    directory = safe_child(root, entry.name)
                    if not directory.is_dir():
                        continue
                    manifest = safe_child(directory, "report.json")
                    if not manifest.is_file():
                        continue
                    data = validate_manifest(read_json(manifest))
                    env, issue = recorded_environment(directory, data)
                    run_id = data.get("run_id")
                    items.append({"id": f"{group}--{entry.name}",
                                  "run_id": run_id if isinstance(run_id, str) and run_id else entry.name,
                                  "group": group, "kernel": env.get("kernel", "unknown"),
                                  "distribution": env.get("distribution", {}).get("PRETTY_NAME") or env.get("system") or "环境未核验",
                                  "execution_context": env.get("execution_context"),
                                  "environment_issue": issue,
                                  "status": data.get("status", "completed" if data.get("completed") else "failed"),
                                  "count": len(data["cases"]) if "cases" in data else 18,
                                  "student_contract": bool(data.get("student_contract")),
                                  "case_keys": [
                                      [c["suite"], c.get("parameters", {}).get("lab"),
                                       c.get("parameters", {}).get("thp_advice"), c.get("parameters", {}).get("repeat"),
                                       c.get("parameters", {}).get("process_thp")]
                                      for c in data.get("cases", [])
                                  ],
                                  "suites": sorted({c["suite"] for c in data["cases"]}) if "cases" in data else ["baseline", "thp"],
                                  "data_origin": data.get("data_origin", "real_execution"),
                                  "legacy": "schema_version" not in data})
                except (OSError, ValueError, TypeError, KeyError, AttributeError):
                    items.append({"id": f"{group}--{entry.name}", "run_id": entry.name,
                                  "group": group, "distribution": "记录损坏", "status": "unreadable", "count": 0})
        return items

    def directory(self, identifier):
        group, sep, name = identifier.partition("--")
        if not sep or not name or "/" in name or "\\" in name:
            raise ValueError("unknown run")
        if group == "external":
            path = self.external_runs.get(name)
        else:
            path = safe_child(self.roots[group], name) if group in self.roots else None
        if path is None or not safe_child(path, "report.json").is_file():
            raise ValueError("unknown run")
        return path

    def command(self, options, parent=None, job_id=None, target=None, recovery=False):
        if (target or self.executor) == "openeuler-vm":
            script = WORK / "openeuler-vm/retest.sh"
            if os.name == "nt":
                def linux_path(path):
                    return subprocess.check_output(["wsl", "-d", configured_wsl_distro(), "--", "wslpath", "-a", Path(path).as_posix()], text=True, timeout=10).strip()
                cmd = ["wsl", "-d", configured_wsl_distro(), "--", "bash", linux_path(script)]
                if job_id:
                    guard = linux_path(WORK / 'vmobserve/process_guard.py')
                    state = linux_path(self.jobs_root / job_id / ('wsl-recovery-process.json' if recovery else 'wsl-process.json'))
                    cmd = ['wsl', '-d', configured_wsl_distro(), '--', 'python3', '-u', guard,
                           '--state', state, '--lease', '12', '--grace', '24', '--', 'bash', linux_path(script)]
                if parent:
                    parent = linux_path(parent)
            else:
                cmd = ["bash", str(script)]
            if job_id:
                cmd += ['--transport-id', job_id]
        else:
            cmd = [sys.executable, str(WORK / "run_all.py")]
        if parent:
            cmd += ["--recheck-from", str(parent)]
        return cmd + options

    def start(self, mode, identifier=None, pattern="sparse", cow_fraction="all", group4_task="all", mib=16):
        options = experiment_args(mode, pattern, cow_fraction, group4_task, mib)
        if self.executor == "local" and platform.system() != "Linux":
            raise ValueError("本机提供回放与导出。请在 Linux 或已配置的 openEuler 虚拟机中采集。")
        parent = self.directory(identifier or "") if mode in ("recheck", "policy-recheck") else None
        if parent:
            report = load_run(parent)
            if (report["integrity"]["status"] != "verified" or report["data_origin"] != "real_execution"
                    or not any(c["suite"] == "thp" for c in report["cases"])):
                raise ValueError("recheck requires a verified v1 real execution; run a full experiment first")
        return self._start_job(mode, options, parent, identifier, pattern, cow_fraction)

    def start_student(self, code, rounds):
        data = validate_submission(code, rounds)
        return self._start_job("student", None, student=(data, rounds))

    def _start_job(self, mode, options, parent=None, identifier=None, pattern=None, cow_fraction=None, student=None):
        with self.lock:
            if self.closing:
                raise RuntimeError('服务正在退出，不能启动新采集')
            if self.job and self.job["status"] in ACTIVE:
                raise RuntimeError("An experiment is already running")
            stamp_format = "%Y%m%dT%H%M%S.%fZ"
            stamp = datetime.strptime(run_id(), stamp_format)
            while True:
                folder = self.jobs_root / stamp.strftime(stamp_format)
                try:
                    folder.mkdir(parents=True, exist_ok=False)
                except FileExistsError:
                    stamp += timedelta(microseconds=1)
                else:
                    break
            if student:
                (folder / "student.c").write_bytes(student[0])
            self.job = {"id": folder.name, "status": "running", "mode": mode,
                        "started_at": timestamp(), "target": "student-isolated" if student else self.executor, "parent": identifier,
                        "pattern": pattern, "cow_fraction": cow_fraction if mode == "cow" else None}
            if student:
                self.job["rounds"] = student[1]
            write_json(folder / "job.json", self.job)
            self.cancel_event = threading.Event()
            self.worker = threading.Thread(target=self._worker, args=(folder, options, parent), daemon=True)
            self.worker.start()
            return dict(self.job)

    def _worker(self, folder, options, parent=None):
        prepared = False
        try:
            student = self.job.get("target", self.executor) == "student-isolated"
            command = (student_command(folder, self.job["rounds"], self.roots["local"]) if student
                       else self.command(options, parent, job_id=folder.name))
            prepared = True
            result = execute(command, folder / "stdout.log", folder / "stderr.log", 190 if student else 1200,
                             cancel_event=self.cancel_event, state_path=folder / 'process.json', grace=24,
                             heartbeat_stdin=os.name == 'nt' and (student or self.executor == 'openeuler-vm'))
        except Exception as exc:
            result = {"status": "failed", "error": {"code": "job_start_failed", "message": str(exc)},
                      "cleanup": {"status": "pending" if prepared else "confirmed"}}
        self._finish(folder, result)

    def _finish(self, folder, result, recovery_log=None):
        with self.lock:
            requested = self.job.get('cancel_reason')
            self.job.update(result)
            self.job["finished_at"] = timestamp()
            # Both runners print the path of their own result; another terminal can run in parallel.
            vm = self.job.get('target', self.executor) == "openeuler-vm"
            prefix = "EVIDENCE_DIRECTORY=" if vm else "RUN_DIRECTORY="
            stdout = folder / "stdout.log"
            text = '\n'.join(p.read_text(encoding='utf-8', errors='replace') for p in (stdout, recovery_log) if p and p.exists())
            names = [Path(line[len(prefix):]).name for line in text.splitlines() if line.startswith(prefix)]
            group = "openeuler" if vm else "local"
            reports = {}
            for name in names:
                identifier = f"{group}--{name}"
                try:
                    reports[identifier] = read_json(safe_child(self.directory(identifier), "report.json")).get("status")
                except (OSError, ValueError, AttributeError):
                    continue
            self.job["new_run_ids"] = list(reports)
            # Exit 3 is the runner's completed-with-deviations result. Require
            # its saved report as well, so an unrelated transport exit stays failed.
            if (result.get("status") == "failed" and result.get("exit_code") == 3 and
                    list(reports.values()) == ["completed_with_deviations"]):
                self.job.update(status="completed_with_deviations", error=None)
            cleanup = result.get('cleanup', {'status': 'pending'})
            if vm:
                transfer = WORK / 'openeuler-vm/transfers' / folder.name / 'transfer.json'
                if transfer.exists():
                    try:
                        metadata = read_json(transfer)
                        self.job['transport'] = metadata
                        if metadata.get('cleanup', {}).get('status') != 'confirmed':
                            cleanup = {'status': 'pending'}
                    except (OSError, ValueError):
                        cleanup = {'status': 'pending'}
            self.job['cleanup'] = cleanup
            if cleanup['status'] != 'confirmed':
                self.job.update(status='cleanup_pending', error={'code':'cleanup_pending', 'message':'进程清理尚未确认，请恢复连接后重试恢复'})
            elif requested:
                self.job.update(status='cancelled', error={'code':requested, 'message':'采集已取消；已保留日志和取回的原始记录'})
            elif result.get('process', {}).get('reason') in ('owner_exited', 'lease_expired'):
                self.job.update(status='interrupted', error={'code':'service_interrupted', 'message':'服务意外退出；已确认进程清理，保留部分记录'})
            # Failed transport stdout/stderr are visible as errors, never substituted with old success.
            self.job["log"] = "\n".join(p.read_text(encoding="utf-8", errors="replace")[-10000:] for p in (folder / "stdout.log", folder / "stderr.log") if p.exists())
            write_json(folder / "job.json", self.job)

    def cancel(self, identifier, reason='user_cancelled'):
        with self.lock:
            if not self.job or self.job['id'] != identifier:
                raise RuntimeError('任务已变化，请刷新后再操作')
            if self.job['status'] not in ACTIVE:
                return dict(self.job)
            self.job.update(status='cancelling' if self.job['status'] != 'cleanup_pending' else 'cleanup_pending', cancel_reason=reason)
            write_json(self.jobs_root / identifier / 'job.json', self.job)
            self.cancel_event.set()
            return dict(self.job)

    def recover(self):
        candidates = []
        for path in sorted(self.jobs_root.glob('*/job.json'), reverse=True):
            try:
                job = read_json(path)
                if job['id'] == path.parent.name:
                    candidates.append(job)
            except (OSError, ValueError, KeyError, TypeError):
                continue
        self.job = next((j for j in candidates if j.get('status') in ACTIVE), candidates[0] if candidates else None)
        if self.job and self.job['status'] in ACTIVE:
            if not (self.jobs_root / self.job['id'] / 'process.json').exists():
                self.job.update(status='interrupted', cleanup={'status':'unknown'},
                                error={'code':'legacy_interrupted', 'message':'旧任务未保存进程清理收据，不按成功处理'})
                write_json(self.jobs_root / self.job['id'] / 'job.json', self.job)
            else:
                self.retry_recovery(self.job['id'])

    def retry_recovery(self, identifier):
        with self.lock:
            if not self.job or self.job['id'] != identifier:
                raise RuntimeError('任务已变化，请刷新后再操作')
            if self.worker and self.worker.is_alive():
                raise RuntimeError('任务仍在停止或恢复中')
            if self.job['status'] not in ACTIVE:
                return dict(self.job)
            self.job['status'] = 'recovering'
            self.cancel_event = threading.Event()
            write_json(self.jobs_root / identifier / 'job.json', self.job)
            self.worker = threading.Thread(target=self._recover_worker, args=(self.jobs_root / identifier,), daemon=True)
            self.worker.start()
            return dict(self.job)

    def _recover_worker(self, folder):
        deadline = time.monotonic() + 30
        state = {}
        while time.monotonic() < deadline:
            try:
                states = [read_json(path) for path in (folder/'process.json', folder/'wsl-process.json', folder/'wsl-recovery-process.json') if path.exists()]
                state = next((s for s in states if s.get('status') in ('starting','running','stopping')), states[0] if states else {})
                if state and state.get('status') not in ('starting', 'running', 'stopping'):
                    break
            except (OSError, ValueError):
                pass
            time.sleep(.1)
        result = dict(status=state.get('status', 'interrupted'), exit_code=state.get('exit_code'), process=state,
                      cleanup=state.get('cleanup', {'status':'pending'}))
        recovery_log = None
        if self.job['target'] == 'openeuler-vm':
            transfer = WORK / 'openeuler-vm/transfers' / folder.name / 'transfer.json'
            if transfer.exists():
                recovery_log = folder / ('recovery-' + run_id() + '.log')
                result = execute(self.command(['--recover-transfer', folder.name], target='openeuler-vm', job_id=folder.name, recovery=True), recovery_log,
                                 recovery_log.with_suffix('.stderr.log'), 70, cancel_event=self.cancel_event,
                                 state_path=folder / 'recovery-process.json', grace=24, heartbeat_stdin=os.name == 'nt')
                if result.get('cleanup', {}).get('status') == 'confirmed':
                    result['status'] = 'interrupted'
                    result['error'] = {'code':'transport_interrupted', 'message':'SSH 或服务已中断；已确认进程清理并保留取回的记录'}
        self._finish(folder, result, recovery_log)

    def close(self):
        with self.lock:
            self.closing = True
            active = self.job and self.job['status'] in ACTIVE
        if active:
            self.cancel(self.job['id'], 'service_shutdown')
        if self.worker:
            self.worker.join(timeout=35)
            if self.worker.is_alive():
                with self.lock:
                    self.job.update(status='cleanup_pending', cleanup={'status':'pending'})
                    write_json(self.jobs_root / self.job['id'] / 'job.json', self.job)


def handler_for(app):
    class Handler(BaseHTTPRequestHandler):
        def allowed_host(self):
            return self.headers.get("Host") in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}")

        def send(self, value, content_type="application/json; charset=utf-8", code=200, attachment=None):
            payload = value if isinstance(value, bytes) else value.encode("utf-8") if isinstance(value, str) else json.dumps(value, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
            if attachment:
                self.send_header("Content-Disposition", f'attachment; filename="{attachment}"')
            try:
                self.end_headers()
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                # Navigation can cancel a download. Do not send a second response.
                self.close_connection = True

        def do_GET(self):
            if not self.allowed_host():
                return self.send({"error": "invalid host"}, code=403)
            parsed = urlparse(self.path)
            query = parse_qs(parsed.query)
            try:
                path = parsed.path
                page = "index.html" if path.startswith("/labs/") and path.count("/") == 2 else WEB_PAGES.get(path)
                if page:
                    file = WEB / page
                    mime = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml"}[file.suffix]
                    return self.send(file.read_bytes(), mime + "; charset=utf-8")
                if path == "/api/course-basics":
                    return self.send(read_json(WORK / "lessons/catalog/basics.json"))
                if path == "/api/lesson":
                    original_ps = read_json(WORK / "lessons/demand/original-ps.json")
                    if query.get("view") == ["observations"]:
                        return self.send({"original_ps": original_ps})
                    return self.send({"original_ps": original_ps,
                                      "student_path": str(WORK / "lessons/demand/student.h"),
                                      "student": (WORK / "lessons/demand/student.h").read_text(encoding="utf-8"),
                                      "reference": (WORK / "proj5-course/access_pattern.h").read_text(encoding="utf-8"),
                                      "worksheet": (WORK / "lessons/demand/WORKSHEET.md").read_text(encoding="utf-8")})
                if path == "/api/config":
                    return self.send({"token": app.token, "executor": app.executor, "host_system": platform.system(), "student_runner": "isolated-v1",
                                      "sequence_missing": sequence_missing_tools(app.executor)})
                if path == "/api/runs":
                    return self.send(app.catalog())
                if path == "/api/job":
                    with app.lock:
                        return self.send(app.job)
                if path == "/api/demand-process-comparison":
                    ids = [query.get(key, [""])[0] for key in ("id", "other")]
                    repeat = int(query.get("repeat", ["0"])[0])
                    phase = query.get("phase", [""])[0]
                    comparison = demand_process_evidence(ids, [load_run(app.directory(id_)) for id_ in ids], repeat, phase)
                    attachment = "demand-process-evidence.json" if query.get("download") == ["1"] else None
                    return self.send(comparison, attachment=attachment)
                if path not in ("/api/report", "/api/evidence", "/api/export"):
                    return self.send({"error": "not found"}, code=404)
                directory = app.directory(query.get("id", [""])[0])
                if path == "/api/evidence":
                    payload = read_evidence(directory, query.get("case", [""])[0], query.get("kind", ["jsonl"])[0])
                    return self.send(payload, "text/plain; charset=utf-8")
                report = load_run(directory)
                if path == "/api/report":
                    return self.send(report)
                format_ = query.get("format", ["html"])[0]
                if format_ == "html":
                    return self.send(html_text(report), "text/html; charset=utf-8", attachment="memory-report.html")
                if format_ == "csv":
                    return self.send("\ufeff" + csv_text(report), "text/csv; charset=utf-8", attachment="memory-samples.csv")
                if format_ == "demand-pair-csv":
                    paired = demand_pair_csv(report, query.get("case", [""])[0])
                    return self.send("\ufeff" + paired, "text/csv; charset=utf-8", attachment="demand-pair-samples.csv")
                if format_ == "json":
                    return self.send(report, attachment="memory-report.json")
                raise ValueError("unsupported export format")
            except (ValueError, OSError, KeyError, TypeError, StopIteration) as exc:
                return self.send({"error": str(exc) or "record not found"}, code=400)

        def reject_post(self, message, code):
            # Windows may reset a socket closed with unread request data, losing
            # the HTTP error. Discard one small buffered body without parsing it.
            self.close_connection = True
            if not self.headers.get("Expect") and not self.headers.get("Transfer-Encoding"):
                timeout = self.connection.gettimeout()
                try:
                    size = int(self.headers.get("Content-Length", "0"))
                    if 0 < size < 4096:
                        self.connection.settimeout(0.25)
                        self.rfile.read1(size)
                except (OSError, ValueError):
                    pass
                finally:
                    self.connection.settimeout(timeout)
            return self.send({"error": message}, code=code)

        def do_POST(self):
            if not self.allowed_host() or self.headers.get("X-VMObserve-Token") != app.token:
                return self.reject_post("invalid host or action token", 403)
            origin = self.headers.get("Origin")
            if origin and origin != f"http://{self.headers['Host']}":
                return self.reject_post("cross-origin actions prohibited", 403)
            if self.path not in ('/api/run', '/api/student/run', '/api/job/cancel', '/api/job/recover'):
                return self.reject_post("not found", 404)
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size < (65536 if self.path == '/api/student/run' else 4096):
                    raise ValueError("invalid request length")
                data = json.loads(self.rfile.read(size))
                if self.path == '/api/student/run':
                    if not isinstance(data, dict) or set(data) != {"code", "rounds"}:
                        raise ValueError("仅接受 C 代码和轮数。")
                    return self.send(app.start_student(data["code"], data["rounds"]), code=202)
                if self.path == '/api/job/cancel':
                    return self.send(app.cancel(data.get('id')), code=202)
                if self.path == '/api/job/recover':
                    return self.send(app.retry_recovery(data.get('id')), code=202)
                return self.send(app.start(data.get("mode"), data.get("id"), data.get("pattern", "sparse"),
                                           data.get("cow_fraction", "all"), data.get("group4_task", "all"), data.get("mib", 16)), code=202)
            except RuntimeError as exc:
                return self.send({"error": str(exc)}, code=409)
            except (ValueError, OSError, KeyError, TypeError, AttributeError) as exc:
                return self.send({"error": str(exc)}, code=400)
    return Handler


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--executor", choices=("local", "openeuler-vm"), default=default_executor())
    parser.add_argument("--run-dir", type=Path, action="append", default=[],
                        help="add an exact run directory to read-only replay; may be repeated")
    parser.add_argument('--jobs-dir', type=Path, default=WORK.parent / 'output/server-jobs',
                        help='task journal owned by one service; isolate this directory for tests')
    args = parser.parse_args(argv)
    lease = None
    try:
        lease = ServiceLease(args.jobs_dir)
        app = Workbench(args.executor, run_dirs=args.run_dir, jobs_root=args.jobs_dir)
        server = WorkbenchHTTPServer(("127.0.0.1", args.port), handler_for(app))
        app.recover()
    except (OSError, ValueError, RuntimeError) as exc:
        if lease:
            lease.close()
        parser.error(str(exc))
    print(f"Local workbench: http://127.0.0.1:{server.server_port} (executor: {args.executor})", flush=True)
    def stop(*_):
        raise KeyboardInterrupt
    previous = {sig: signal.signal(sig, stop) for sig in (signal.SIGTERM, signal.SIGINT)}
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        for sig in previous:
            signal.signal(sig, signal.SIG_IGN)
        app.close()
        server.server_close()
        lease.close()
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    return 0
