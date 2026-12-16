"""Real OS processes with diagnostic workloads; no new memory measurements."""
import ctypes
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from urllib.request import ProxyHandler, Request, build_opener
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'work'))
from vmobserve.common import execute, read_json, write_json
from vmobserve.jobs import ServiceLease
from vmobserve.server import Workbench


def wait_until(check, seconds=12):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(.05)
    raise AssertionError('condition did not become true')


def alive(pid):
    if os.name == 'nt':
        from ctypes import wintypes as w
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
        kernel.OpenProcess.restype = w.HANDLE
        kernel.GetExitCodeProcess.argtypes = [w.HANDLE, ctypes.POINTER(w.DWORD)]
        kernel.CloseHandle.argtypes = [w.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        code = w.DWORD()
        ok = kernel.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel.CloseHandle(handle)
        return bool(ok and code.value == 259)
    try:
        return (Path('/proc') / str(pid) / 'stat').read_text().rsplit(')', 1)[1].split()[0] != 'Z'
    except OSError:
        return False


def workload(folder):
    # Both processes keep the original output descriptors; neither daemonizes.
    code = "import os,subprocess,sys,time,json; p=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)']); "
    code += "print(json.dumps([os.getpid(),p.pid]),flush=True); time.sleep(60)"
    return [sys.executable, '-u', '-c', code]


class ProcessLifecycleTests(unittest.TestCase):
    def test_failure_before_process_start_does_not_leave_a_stuck_task(self):
        with tempfile.TemporaryDirectory() as temporary:
            app=Workbench('local',roots={},jobs_root=Path(temporary))
            def unavailable(*args,**kwargs): raise OSError('configured environment unavailable')
            app.command=unavailable
            with (patch('vmobserve.server.platform.system', return_value='Linux'),
                  patch('vmobserve.server.run_id', return_value='20261209T000000.123456Z')):
                first = app.start('sequence')
                app.worker.join(timeout=5)
                self.assertEqual(app.job['status'],'failed')
                self.assertEqual(app.job['cleanup']['status'],'confirmed')
                app.command=lambda *args,**kwargs:[sys.executable,'-c','print("new task")']
                recovered = app.start('sequence')
                app.worker.join(timeout=5)
                self.assertEqual(app.job['status'],'completed')
                self.assertNotEqual(first['id'], recovered['id'])
                self.assertEqual(read_json(Path(temporary) / first['id'] / 'job.json')['status'], 'failed')

    def test_cancellation_and_timeout_remove_descendants_and_keep_output(self):
        for reason in ('cancel', 'timeout'):
            with self.subTest(reason=reason), tempfile.TemporaryDirectory() as temporary:
                folder = Path(temporary)
                event, results = threading.Event(), []
                worker = threading.Thread(target=lambda: results.append(execute(workload(folder), folder/'out', folder/'err',
                                                                               60 if reason == 'cancel' else .8, cancel_event=event)))
                worker.start()
                wait_until(lambda: (folder/'out').exists() and (folder/'out').stat().st_size)
                pids = json.loads((folder/'out').read_text())
                if reason == 'cancel':
                    event.set()
                worker.join(timeout=12)
                self.assertFalse(worker.is_alive())
                self.assertEqual(results[0]['status'], 'cancelled' if reason == 'cancel' else 'timeout')
                self.assertEqual(results[0]['cleanup']['status'], 'confirmed')
                wait_until(lambda: all(not alive(pid) for pid in pids))

    def test_owner_hard_exit_still_cleans_the_tree(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            script = 'import sys; from pathlib import Path; sys.path.insert(0,sys.argv[1]); from vmobserve.common import execute; '
            script += 'execute(' + repr(workload(folder)) + ',Path(sys.argv[2])/"out",Path(sys.argv[2])/"err",60)'
            owner = subprocess.Popen([sys.executable, '-B', '-c', script, str(ROOT/'work'), str(folder)])
            try:
                wait_until(lambda: (folder/'out').exists() and (folder/'out').stat().st_size)
                pids = json.loads((folder/'out').read_text())
                owner.kill()
                owner.wait(timeout=5)
                wait_until(lambda: all(not alive(pid) for pid in pids))
                state = wait_until(lambda: read_json(folder/'out.process.json') if read_json(folder/'out.process.json').get('cleanup',{}).get('status') == 'confirmed' else None)
                self.assertEqual(state['reason'], 'owner_exited')
                self.assertEqual(state['cleanup']['status'], 'confirmed')
                wait_until(lambda: not alive(state['guard_pid'])
                           and (not state.get('target_pid') or not alive(state['target_pid'])))
            finally:
                if owner.poll() is None:
                    owner.kill()
                    owner.wait()

    def test_workbench_cancel_shutdown_and_journal_recovery(self):
        for action in ('cancel', 'shutdown'):
            with self.subTest(action=action), tempfile.TemporaryDirectory() as temporary:
                folder = Path(temporary)
                app = Workbench('local', roots={}, jobs_root=folder)
                app.command = lambda *args, **kwargs: workload(folder)
                with patch('vmobserve.server.platform.system', return_value='Linux'):
                    job = app.start('sequence')
                output = folder/job['id']/'stdout.log'
                wait_until(lambda: output.exists() and output.stat().st_size)
                pids = json.loads(output.read_text())
                if action == 'cancel':
                    with self.assertRaises(RuntimeError):
                        app.cancel('stale-id')
                    app.cancel(job['id'])
                    app.worker.join(timeout=12)
                else:
                    app.close()
                self.assertEqual(app.job['status'], 'cancelled')
                self.assertEqual(app.job['cleanup']['status'], 'confirmed')
                wait_until(lambda: all(not alive(pid) for pid in pids))
                restarted = Workbench('local', roots={}, jobs_root=folder)
                restarted.recover()
                self.assertEqual(restarted.job['id'], job['id'])
                self.assertEqual(restarted.job['status'], 'cancelled')

    def test_recovery_blocks_new_jobs_until_cleanup_is_confirmed(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            app = Workbench('local', roots={}, jobs_root=folder)
            app.job = dict(id='test-job', target='local', status='cleanup_pending')
            (folder/'test-job').mkdir()
            write_json(folder/'test-job/job.json', app.job)
            write_json(folder/'test-job/process.json', dict(status='cancelled', reason='owner_exited', cleanup={'status':'confirmed'}))
            with patch('vmobserve.server.platform.system', return_value='Linux'), self.assertRaises(RuntimeError):
                app.start('sequence')
            app.retry_recovery('test-job')
            app.worker.join(timeout=5)
            self.assertEqual(app.job['status'], 'interrupted')
            self.assertEqual(app.job['cleanup']['status'], 'confirmed')

    def test_service_journal_has_exactly_one_owner(self):
        with tempfile.TemporaryDirectory() as temporary:
            first = ServiceLease(temporary)
            try:
                with self.assertRaises(RuntimeError):
                    ServiceLease(temporary)
            finally:
                first.close()
            second = ServiceLease(temporary)
            second.close()

    def test_cancellation_during_compile_marks_run_cancelled_not_compile_failed(self):
        from vmobserve import runner
        with tempfile.TemporaryDirectory() as temporary:
            out_root = Path(temporary)
            args = runner.parser().parse_args(['--suite', 'course', '--repeats', '1', '--output', str(out_root)])
            def fake_execute(cmd, stdout, stderr, timeout, **kwargs):
                Path(stdout).write_text('', encoding='utf-8')
                Path(stderr).write_text('', encoding='utf-8')
                if any(str(x).endswith('allocator_probe.c') for x in cmd):
                    return {'command': [str(x) for x in cmd], 'status': 'cancelled', 'exit_code': 130,
                            'error': {'code': 'cancelled', 'message': 'process cancelled'}, 'cleanup': {'status': 'confirmed'}}
                return {'command': [str(x) for x in cmd], 'status': 'completed', 'exit_code': 0,
                        'error': None, 'cleanup': {'status': 'confirmed'}}
            with (patch('vmobserve.runner.collection_environment_issue', return_value=None),
                  patch('vmobserve.runner.execute', side_effect=fake_execute)):
                code, run_dir = runner.run(args)
            rep = read_json(run_dir / 'report.json')
            self.assertEqual(code, 130)
            self.assertEqual(rep['status'], 'cancelled')
            self.assertFalse(rep['completed'])
            self.assertEqual(rep['builds']['course']['status'], 'cancelled')
            self.assertTrue(all(c['status'] == 'not_run' and c.get('error') is None for c in rep['cases']))

    def test_remote_cleanup_pending_cannot_be_overridden_by_a_cancelled_client(self):
        with tempfile.TemporaryDirectory() as temporary, patch('vmobserve.server.WORK',Path(temporary)/'work'):
            folder=Path(temporary)
            app=Workbench('openeuler-vm',roots={},jobs_root=folder/'jobs')
            app.job={'id':'owned-job','target':'openeuler-vm','status':'cancelling','cancel_reason':'user_cancelled'}
            journal=app.jobs_root/'owned-job'
            journal.mkdir(parents=True)
            transfer=folder/'work/openeuler-vm/transfers/owned-job/transfer.json'
            write_json(transfer,{'status':'cleanup_pending','cleanup':{'status':'pending'}})
            result={'status':'cancelled','cleanup':{'status':'confirmed'},'exit_code':130}
            app._finish(journal,result)
            self.assertEqual(app.job['status'],'cleanup_pending')
            with self.assertRaises(RuntimeError): app.start('sequence')
            write_json(transfer,{'status':'cancelled','cleanup':{'status':'confirmed'}})
            app._finish(journal,result)
            self.assertEqual(app.job['status'],'cancelled')

    def test_actual_service_hard_exit_and_restart_recover_the_journal(self):
        self.check_service_exit(force=True)

    def test_actual_service_termination_cleans_and_persists_state(self):
        self.check_service_exit(force=False)

    def check_service_exit(self, force):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            boot = 'import sys; sys.path.insert(0,sys.argv[1]); from vmobserve import server; '
            boot += 'server.Workbench.command=lambda *args,**kwargs:' + repr(workload(folder)) + '; '
            boot += "server.platform.system=lambda:'Linux'; server.main(sys.argv[2:])"
            opener = build_opener(ProxyHandler({}))
            children = []
            def launch(name):
                out = (folder/(name+'.stdout')).open('wb')
                err = (folder/(name+'.stderr')).open('wb')
                proc = subprocess.Popen([sys.executable,'-B','-u','-c',boot,str(ROOT/'work'),
                                         '--executor','local','--port','0','--jobs-dir',str(folder/'jobs')], stdout=out, stderr=err)
                children.append((proc,out,err))
                import re
                url = wait_until(lambda: re.search(r'http://127\.0\.0\.1:\d+', (folder/(name+'.stdout')).read_text()))
                return proc, url[0]
            def get(base, path):
                with opener.open(base+path, timeout=5) as response:
                    return json.load(response)
            try:
                first, base = launch('before')
                token = get(base, '/api/config')['token']
                request = Request(base+'/api/run', data=b'{"mode":"sequence"}',
                                  headers={'Content-Type':'application/json','X-VMObserve-Token':token})
                with opener.open(request,timeout=5) as response:
                    job=json.load(response)
                raw=folder/'jobs'/job['id']/'stdout.log'
                wait_until(lambda: raw.exists() and raw.stat().st_size)
                pids=json.loads(raw.read_text())
                first.kill() if force else first.terminate()
                first.wait(timeout=5)
                restarted, base = launch('after')
                restored=wait_until(lambda: (value if value and value['status'] not in ('running','recovering','cancelling') else None)
                                    if (value:=get(base,'/api/job')) else None)
                self.assertEqual(restored['id'],job['id'])
                self.assertEqual(restored['status'],'cancelled' if os.name=='posix' and not force else 'interrupted')
                self.assertEqual(restored['cleanup']['status'],'confirmed')
                wait_until(lambda: all(not alive(pid) for pid in pids))
            finally:
                for proc,out,err in children:
                    if proc.poll() is None:
                        proc.terminate()
                        proc.wait(timeout=10)
                    out.close(); err.close()


if __name__ == '__main__':
    unittest.main()
