"""Bounded SSH collection and recovery for one uniquely named transfer."""
import argparse
import json
from pathlib import Path
import re
import shlex
import shutil
import sys
import tarfile
import threading
import uuid

from .common import cancellation_requested, cancellation_signals, digest, execute, read_json, run_id, timestamp, write_json
from .replay import load_run, safe_child
from .runner import source_entries

REMOTE_CHECK = '''import json,os,sys,time
from pathlib import Path
root=Path(sys.argv[1]); deadline=time.monotonic()+20
if len(sys.argv)>2:
    try: identity=(root/'identity').read_text()
    except OSError: identity=None
    if identity!=sys.argv[2]:
        print(json.dumps({'status':'identity_mismatch','cleanup':{'status':'pending'}})); raise SystemExit(0)
while True:
    try: state=json.loads((root/'process.json').read_text())
    except (OSError,ValueError): state={}
    alive=False
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit(): continue
        try:
            fields=(entry/'stat').read_text().rsplit(')',1)[1].split()
            if fields[0]!='Z' and Path(os.readlink(entry/'cwd')).is_relative_to(root): alive=True
        except (OSError,ValueError,IndexError): pass
    if not alive:
        if state.get('status') in (None,'starting','running','stopping'): state={'status':'interrupted' if state else 'not_started'}
        state['cleanup']={'status':'confirmed'}
        print(json.dumps(state)); break
    if time.monotonic()>=deadline:
        print(json.dumps({'status':'unknown','cleanup':{'status':'pending'}})); break
    time.sleep(.2)
'''


class Transport:
    def __init__(self, args):
        self.args = args
        self.vm = args.vm_dir.resolve()
        self.identifier = args.recover_transfer or args.transport_id or run_id()
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}(?:\.[A-Za-z0-9_-]+)?', self.identifier):
            raise ValueError('invalid transfer identifier')
        self.folder = self.vm / 'transfers' / self.identifier
        self.remote = '/root/proj5-transfers/' + self.identifier
        self.options = ['-i', str(args.key), '-o', 'UserKnownHostsFile=' + str(args.state_dir / 'known_hosts'),
                        '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no', '-o', 'BatchMode=yes',
                        '-o', 'ConnectTimeout=5', '-o', 'ConnectionAttempts=1',
                        '-o', 'ServerAliveInterval=3', '-o', 'ServerAliveCountMax=3']
        self.ssh = ['ssh', *self.options, '-p', str(args.port), 'root@127.0.0.1']
        self.scp = ['scp', *self.options, '-P', str(args.port)]
        if args.recover_transfer:
            self.state = read_json(self.folder / 'transfer.json')
            if self.state.get('remote_directory') != self.remote:
                raise ValueError('transfer identity does not match its archive')
        else:
            self.folder.mkdir(parents=True, exist_ok=False)
            self.state = dict(kind='real_vm_transport', id=self.identifier, status='running', stage='package',
                              host_started_at=timestamp(), remote_directory=self.remote,
                              remote_identity=self.identifier,
                              cleanup={'status': 'confirmed'}, remote_started=False)
        self.attempt = uuid.uuid4().hex[:8]
        print('TRANSFER_DIRECTORY=' + str(self.folder), flush=True)

    def checkpoint(self, **values):
        self.state.update(values)
        write_json(self.folder / 'transfer.json', self.state)

    def command(self, command, name, timeout=30, cleanup=False, heartbeat=False):
        result = execute(command, self.folder / (name + '.log'), self.folder / (name + '.stderr.log'), timeout,
                         cancel_event=threading.Event() if cleanup else None, heartbeat_stdin=heartbeat, grace=8)
        if result['status'] != 'completed':
            print(f"{name}: {result['status']}", file=sys.stderr, flush=True)
            detail = (self.folder / (name + '.stderr.log')).read_text('utf-8', errors='replace')[-4000:]
            if detail:
                print(detail, file=sys.stderr, flush=True)
        return result

    def require(self, result):
        if result['status'] != 'completed':
            raise RuntimeError(result['error']['message'])

    def prepare(self, argv):
        with tarfile.open(self.folder / 'experiments.tar.gz', 'w:gz') as archive:
            for path, relative in source_entries():
                if path.is_file():
                    archive.add(path, arcname=relative.as_posix(), recursive=False)
        self.checkpoint(stage='preflight')
        command = 'set -e; mkdir -p ' + shlex.quote(self.remote) + '; test ! -e ' + shlex.quote(self.remote+'/identity')
        command += '; printf %s ' + shlex.quote(self.identifier) + ' > ' + shlex.quote(self.remote+'/identity')
        command += '; command -v gcc; command -v python3; uname -r; date -u'
        self.require(self.command([*self.ssh, command], 'preflight'))
        self.checkpoint(stage='upload')
        self.require(self.command([*self.scp, str(self.folder / 'experiments.tar.gz'),
                                   'root@127.0.0.1:' + self.remote + '/source.tar.gz'], 'upload'))
        staged = []
        argv = list(argv)
        while argv:
            option = argv.pop(0)
            if option == '--output' or option.startswith('--output='):
                raise ValueError('transport owns output placement to guarantee retrieval')
            if option == '--recheck-from':
                parent = Path(argv.pop(0)).resolve()
                report = load_run(parent)
                if report['integrity']['status'] != 'verified' or report['data_origin'] != 'real_execution':
                    raise ValueError('recheck needs a verified real record')
                dest = self.folder / 'parent'
                dest.mkdir()
                for name, sha in [('report.json', report['original_report_sha256']), ('environment.json', report['artifacts']['environment.json'])]:
                    shutil.copyfile(safe_child(parent, name), dest / name)
                    if digest(dest / name) != sha:
                        raise ValueError('parent record changed during staging')
                self.require(self.command([*self.scp, '-r', str(dest), 'root@127.0.0.1:' + self.remote + '/'], 'parent'))
                staged += [option, self.remote + '/parent']
            elif option == '--student-source' or option.startswith('--student-source='):
                source = Path(argv.pop(0) if option == '--student-source' else option.split('=', 1)[1]).resolve()
                shutil.copyfile(source, self.folder / 'student.c')
                self.require(self.command([*self.scp, str(self.folder / 'student.c'),
                                           'root@127.0.0.1:' + self.remote + '/student.c'], 'student'))
                self.checkpoint(student_source_sha256=digest(self.folder / 'student.c'))
                staged += ['--student-source', self.remote + '/student.c']
            else:
                staged.append(option)
        return staged

    def collect(self, argv):
        staged = self.prepare(argv)
        self.checkpoint(stage='guest_execution', remote_started=True, cleanup={'status': 'pending'})
        command = ['python3', '-u', 'vmobserve/process_guard.py', '--state', 'process.json', '--lease', '12', '--grace', '4',
                   '--timeout', '1200', '--', 'python3', '-u', 'run_all.py', '--require-openeuler', *staged]
        script = 'cd ' + shlex.quote(self.remote) + ' && tar xzf source.tar.gz && '
        if self.state.get('student_source_sha256'):
            script += 'echo ' + shlex.quote(self.state['student_source_sha256'] + '  student.c') + ' | sha256sum -c - && '
        script += 'VMOBSERVE_CONTEXT=qemu-tcg exec ' + shlex.join(command)
        result = self.command([*self.ssh, script], 'guest-run', 1210, heartbeat=True)
        self.checkpoint(remote_exit_code=result['exit_code'], execution_status=result['status'], stage='cleanup')
        if cancellation_requested():
            self.state['status'] = 'cancelled'
        elif result['exit_code'] in (0, 3) and result['status'] in ('completed', 'failed'):
            self.state['status'] = 'completed'
        else:
            self.state['status'] = 'failed'
        return self.recover()

    def recover(self):
        self.attempt = uuid.uuid4().hex[:8]
        if self.state.get('remote_started'):
            identity = [self.state['remote_identity']] if self.state.get('remote_identity') else []
            result = self.command([*self.ssh, shlex.join(['python3', '-c', REMOTE_CHECK, self.remote, *identity])],
                                  'cleanup-' + self.attempt, 28, cleanup=True)
            try:
                receipt = json.loads((self.folder / ('cleanup-' + self.attempt + '.log')).read_text('utf-8'))
                confirmed = result['status'] == 'completed' and receipt['cleanup']['status'] == 'confirmed'
            except (OSError, ValueError, KeyError, TypeError):
                receipt, confirmed = {}, False
            self.checkpoint(remote_process=receipt, cleanup={'status': 'confirmed' if confirmed else 'pending'})
            if not confirmed:
                self.checkpoint(status='cleanup_pending', host_finished_at=timestamp())
                return 4
            self.checkpoint(stage='retrieval')
            result = self.command([*self.scp, '-r', 'root@127.0.0.1:' + self.remote + '/runs', str(self.folder / ('retrieved-' + self.attempt))],
                                  'retrieval-' + self.attempt, 30, cleanup=True)
            self.checkpoint(retrieval_exit_code=result['exit_code'])
            if result['status'] == 'completed':
                for directory in sorted((self.folder / ('retrieved-' + self.attempt)).iterdir()):
                    if not directory.is_dir() or not (directory / 'report.json').is_file():
                        continue
                    destination = self.vm / 'guest-runs' / directory.name
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    if destination.exists():
                        if digest(destination / 'report.json') != digest(directory / 'report.json'):
                            raise ValueError('refusing to overwrite an existing guest record')
                    else:
                        staging = self.folder / ('publish-' + uuid.uuid4().hex)
                        shutil.copytree(directory, staging)
                        staging.rename(destination)
                    print('EVIDENCE_DIRECTORY=' + str(destination), flush=True)
            elif self.state.get('status') == 'completed':
                self.state['status'] = 'failed'
        if self.state['status'] in ('running', 'cleanup_pending'):
            self.state['status'] = 'interrupted'
        self.checkpoint(stage='finished', host_finished_at=timestamp())
        return 130 if self.state['status'] == 'cancelled' else (self.state.get('remote_exit_code') or 0) if self.state['status'] == 'completed' else 1


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--vm-dir', type=Path, required=True)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--key', type=Path, required=True)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--transport-id')
    parser.add_argument('--recover-transfer')
    args, runner_args = parser.parse_known_args(argv)
    if not 0 < args.port < 65536:
        parser.error('invalid SSH port')
    transport = None
    with cancellation_signals():
        try:
            transport = Transport(args)
            return transport.recover() if args.recover_transfer else transport.collect(runner_args)
        except Exception as exc:
            if transport:
                transport.checkpoint(status='cancelled' if cancellation_requested() else 'failed', error=str(exc))
                try:
                    return transport.recover()
                except Exception as recovery_error:
                    transport.checkpoint(status='cleanup_pending' if transport.state.get('remote_started') else 'failed', recovery_error=str(recovery_error))
            print(str(exc), file=sys.stderr)
            return 4 if transport and transport.state['status'] == 'cleanup_pending' else 1


if __name__ == '__main__':
    raise SystemExit(main())
