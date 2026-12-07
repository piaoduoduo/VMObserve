"""Run repeatable software checks; never collect a new Linux experiment."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]


def now():
    return datetime.now(timezone.utc).isoformat()


def write_json(path, value):
    with path.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)
        stream.write('\n')


def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args], stderr=subprocess.PIPE)


def source_snapshot(exclude=None):
    names = git('ls-files', '-c', '-o', '--exclude-standard', '-z').decode('utf-8').split('\0')
    return {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest()
            for name in sorted(set(names)) if name and (ROOT / name).is_file()
            and (exclude is None or not (ROOT / name).is_relative_to(exclude))}


def run_step(output, name, command, timeout=120, blocked_exit=None):
    """Retain raw output even when a child fails or times out."""
    step = dict(name=name, command=command, started_at=now())
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', PYTHONUTF8='1')
    try:
        child = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, timeout=timeout)
        stdout, stderr = child.stdout, child.stderr
        step.update(exit_code=child.returncode,
                    status='passed' if child.returncode == 0 else 'blocked' if child.returncode == blocked_exit else 'failed')
    except subprocess.TimeoutExpired as exc:
        stdout, stderr = exc.stdout or b'', exc.stderr or b''
        step.update(status='failed', exit_code=None, error='timeout', timeout_seconds=timeout)
    except OSError as exc:
        stdout, stderr = b'', str(exc).encode('utf-8')
        step.update(status='blocked', exit_code=None, error=type(exc).__name__)
    for suffix, content in [('stdout.log', stdout), ('stderr.log', stderr)]:
        path = output / (name + '.' + suffix)
        with path.open('xb') as stream:
            stream.write(content)
        step[suffix.split('.')[0]] = path.name
    step['finished_at'] = now()
    if name == 'python':
        text = stderr.decode('utf-8', errors='replace')
        match = re.search(r'Ran (\d+) tests?', text)
        if match:
            step['tests_run'] = int(match[1])
            skip = re.search(r'skipped=(\d+)', text)
            step['skipped'] = int(skip[1]) if skip else 0
    elif name == 'node':
        text = stdout.decode('utf-8', errors='replace')
        for label in ['tests', 'pass', 'fail', 'skipped']:
            match = re.search(r'^# ' + label + r' (\d+)', text, re.MULTILINE)
            if match:
                step[label] = int(match[1])
    elif name == 'bundled' and step['status'] == 'passed':
        try:
            data = json.loads(stdout)
            if data.get('status') != 'passed':
                raise ValueError('validator did not report passed')
            step['run_ids'] = sorted(set(re.findall(r'202\d{5}T\d{6}\.\d{6}Z', stdout.decode('utf-8'))))
        except (ValueError, TypeError):
            step.update(status='failed', error='invalid validator receipt')
    write_json(output / (name + '.command.json'), step)
    print(name + ': ' + step['status'], flush=True)
    return step


def overall_status(steps, source_unchanged):
    if not source_unchanged or any(s['status'] == 'failed' for s in steps):
        return 'failed'
    if any(s['status'] == 'blocked' for s in steps):
        return 'blocked'
    if any(s['status'] == 'not_run' for s in steps):
        return 'partial'
    return 'passed'


def browser_step(output, node, args):
    logs = [(output / ('server.' + suffix)).open('xb') for suffix in ['stdout.log', 'stderr.log']]
    server = None
    try:
        command = [sys.executable, '-X', 'utf8', '-B', str(ROOT / 'work/launch.py'), '--executor', 'local', '--port', '0',
                   '--jobs-dir', str(output / 'server-jobs')]
        for directory in args.student_run:
            command.extend(['--run-dir', str(directory.resolve())])
        server = subprocess.Popen(command, cwd=ROOT, stdout=logs[0], stderr=logs[1],
                                  env=dict(os.environ, PYTHONDONTWRITEBYTECODE='1', PYTHONUTF8='1'))
        start = time.monotonic()
        while time.monotonic() - start < 20:
            match = re.search(r'http://127\.0\.0\.1:\d+', (output / 'server.stdout.log').read_text('utf-8'))
            if match:
                base = match[0]
                break
            if server.poll() is not None:
                raise RuntimeError('test replay service exited before startup')
            time.sleep(0.1)
        else:
            raise RuntimeError('test replay service startup timed out')
        write_json(output / 'server.command.json', dict(command=command, pid=server.pid, url=base,
                                                        executor='local', new_linux_sampling=False))
        command = [node, str(ROOT / 'tests/browser/regression.mjs'), '--base-url', base,
                   '--output', str(output / 'browser')]
        if args.student_run:
            command.extend(['--student-record', 'external--' + args.student_run[0].resolve().name])
        for flag, value in [('--browser-executable', args.browser_executable), ('--downloads-dir', args.downloads_dir)]:
            if value:
                command.extend([flag, str(Path(value).resolve())])
        step = run_step(output, 'browser', command, timeout=240, blocked_exit=2)
        receipt = output / 'browser/RESULT.json'
        if receipt.is_file():
            data = json.loads(receipt.read_bytes())
            step['checks'] = data.get('checks', [])
            step['receipt'] = 'browser/RESULT.json'
            if step['status'] == 'passed' and data.get('status') != 'passed':
                step.update(status='failed', error='browser receipt did not report passed')
        elif step['status'] == 'passed':
            step.update(status='failed', error='browser receipt missing')
        if step['status'] == 'passed':
            command = [sys.executable, '-X', 'utf8', '-B', str(ROOT / 'work/verify_submission.py'),
                       '--worksheet', str(output / 'browser/downloads/vmobserve-learning-notes.json')]
            for directory in args.student_run:
                command.extend(['--records', str(directory.resolve())])
            worksheet = run_step(output, 'downloaded_worksheet', command)
            step['downloaded_worksheet_verification'] = worksheet
            if worksheet['status'] != 'passed':
                step.update(status=worksheet['status'], error='downloaded worksheet failed independent offline verification')
        return step
    except (OSError, ValueError, RuntimeError) as exc:
        return dict(name='browser', status='blocked', error=str(exc))
    finally:
        if server is not None:
            server.terminate()
            try:
                server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=5)
        for stream in logs:
            stream.close()


def main(argv=None):
    if sys.version_info < (3, 10):
        print('Python 3.10+ is required.', file=sys.stderr)
        return 2
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, help='new evidence directory; existing directories are never overwritten')
    parser.add_argument('--skip-browser', action='store_true', help='explicit partial run; returns 2, never full passed')
    parser.add_argument('--browser-executable', help='installed Edge/Chromium executable, if not auto-detected')
    parser.add_argument('--downloads-dir', help='existing default browser download directory; does not change browser settings')
    parser.add_argument('--student-run', type=Path, action='append', default=[])
    parser.add_argument('--worksheet', type=Path)
    parser.add_argument('--records', type=Path, action='append', default=[])
    args = parser.parse_args(argv)
    if len(args.student_run) > 2 or (args.records and not args.worksheet):
        parser.error('use at most two --student-run directories; --records requires --worksheet')
    target = args.output or ROOT / 'output/regression' / datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    output = target.resolve()
    try:
        output.mkdir(parents=True, exist_ok=False)
    except OSError as exc:
        print('Cannot create a new evidence directory: ' + str(exc), file=sys.stderr)
        return 2
    started = now()
    try:
        before = source_snapshot(output)
        head = git('rev-parse', 'HEAD').decode().strip()
        dirty = git('status', '--porcelain').decode('utf-8')
    except (OSError, subprocess.SubprocessError) as exc:
        error = getattr(exc, 'stderr', None) or str(exc).encode('utf-8')
        (output / 'provenance.stderr.log').write_bytes(error)
        result = dict(schema_version='vmobserve.regression/v1', status='blocked', complete=False,
                      started_at=started, finished_at=now(), tested_state='working_tree',
                      steps=[dict(name='provenance', status='blocked', error='Git checkout and readable source files required',
                                  stderr='provenance.stderr.log')], new_linux_sampling=False, independent_learner_trial=False)
        write_json(output / 'RESULT.json', result)
        write_json(output / 'ARTIFACTS_SHA256.json', {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                                                   for p in output.iterdir() if p.is_file()})
        print(json.dumps(dict(status='blocked', complete=False, evidence=str(output)), ensure_ascii=False))
        return 2
    write_json(output / 'SOURCE_SHA256.json', before)
    version = subprocess.run([sys.executable, '--version'], capture_output=True, text=True).stdout.strip()
    node = shutil.which('node') or 'node'
    try:
        node_version = subprocess.check_output([node, '--version'], timeout=10).decode().strip()
        node_ready = int(node_version.lstrip('v').split('.')[0]) >= 22
    except (OSError, ValueError, subprocess.SubprocessError):
        node_version, node_ready = None, False
    steps = [run_step(output, 'python', [sys.executable, '-X', 'utf8', '-B', '-m', 'unittest',
                                       'discover', '-s', str(ROOT / 'tests'), '-p', 'test_*.py', '-v'])]
    steps.append(run_step(output, 'node', [node, '--test', '--test-reporter=tap',
                                         *map(str, sorted((ROOT / 'tests').glob('test_*.mjs')))]) if node_ready
                 else dict(name='node', status='blocked', error='Node.js 22+ is required'))
    steps.append(run_step(output, 'bundled', [sys.executable, '-X', 'utf8', '-B', str(ROOT / 'work/verify_submission.py')]))
    if args.student_run:
        command = [sys.executable, '-X', 'utf8', '-B', str(ROOT / 'work/verify_submission.py')]
        for folder in args.student_run:
            command.extend(['--student-run', str(folder.resolve())])
        steps.append(run_step(output, 'student_records', command))
    if args.worksheet:
        command = [sys.executable, '-X', 'utf8', '-B', str(ROOT / 'work/verify_submission.py'),
                   '--worksheet', str(args.worksheet.resolve())]
        for folder in args.records:
            command.extend(['--records', str(folder.resolve())])
        steps.append(run_step(output, 'worksheet', command))
    steps.append(dict(name='browser', status='not_run', reason='explicit --skip-browser') if args.skip_browser
                 else browser_step(output, node, args) if node_ready
                 else dict(name='browser', status='blocked', error='Node.js 22+ is required'))
    unchanged = before == source_snapshot(output)
    status = overall_status(steps, unchanged)
    result = dict(schema_version='vmobserve.regression/v1', status=status, complete=status == 'passed',
                  started_at=started, finished_at=now(), git_head=head, tested_state='working_tree',
                  git_status_before=dirty, python=version, node=node_version,
                  host=dict(system=platform.system(), release=platform.release(), machine=platform.machine()),
                  source_files_unchanged_during_run=unchanged,
                  source_manifest='SOURCE_SHA256.json', steps=steps, new_linux_sampling=False,
                  independent_learner_trial=False)
    write_json(output / 'RESULT.json', result)
    artifacts = {p.relative_to(output).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                 for p in sorted(output.rglob('*')) if p.is_file() and
                 not p.is_relative_to(output / 'browser/profile')}
    write_json(output / 'ARTIFACTS_SHA256.json', artifacts)
    print(json.dumps(dict(status=status, complete=result['complete'], evidence=str(output)), ensure_ascii=False))
    return 0 if status == 'passed' else 1 if status == 'failed' else 2


if __name__ == '__main__':
    raise SystemExit(main())
