"""Opt-in real SSH fault injection; kills only this verifier's SSH client.

Uses diagnostic sleeping processes, not memory measurements. Never stops sshd,
the VM, or another session, and never changes trust records or network settings.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'work'))
from vmobserve.common import write_json
from vmobserve.vm_transport import REMOTE_CHECK


def wait(check, seconds=25):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            value = check()
            if value:
                return value
        except (OSError, ValueError):
            pass
        time.sleep(.1)
    raise RuntimeError('timed out waiting for diagnostic state')


def verify(output):
    if sys.platform != 'linux':
        raise ValueError('run this check on the Linux/WSL host of the existing VM')
    state = Path(os.getenv('PROJ5_VM_STATE_DIR', '/root/proj5-vm'))
    key = Path(os.getenv('PROJ5_VM_KEY', str(state/'id_ed25519')))
    known = state/'known_hosts'
    before = hashlib.sha256(known.read_bytes()).hexdigest()
    port = os.getenv('PROJ5_VM_PORT', '2226')
    options = ['-i',str(key),'-o','UserKnownHostsFile='+str(known),'-o','StrictHostKeyChecking=yes',
               '-o','UpdateHostKeys=no','-o','BatchMode=yes','-o','ConnectTimeout=5']
    ssh = ['ssh',*options,'-p',port,'root@127.0.0.1']
    output.mkdir(parents=True, exist_ok=False)
    checks=[]
    for action in ('eof', 'ssh_client_killed', 'heartbeat_stopped'):
        folder=output/action
        folder.mkdir()
        remote='/root/proj5-transfers/lifecycle-'+uuid.uuid4().hex
        subprocess.run([*ssh,'mkdir -p '+shlex.quote(remote)],check=True,capture_output=True,timeout=10)
        subprocess.run(['scp',*options,'-P',port,str(ROOT/'work/vmobserve/process_guard.py'),
                        'root@127.0.0.1:'+remote+'/guard.py'],check=True,capture_output=True,timeout=10)
        payload="import subprocess,sys,os,time,json; p=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)']); print(json.dumps([os.getpid(),p.pid]),flush=True); time.sleep(60)"
        command='cd '+shlex.quote(remote)+' && exec '+shlex.join(['python3','-u','guard.py','--state','process.json',
                '--lease','3','--grace','1','--timeout','60','--','python3','-u','-c',payload])
        with (folder/'stdout.log').open('wb') as stdout, (folder/'stderr.log').open('wb') as stderr:
            client=subprocess.Popen([*ssh,command],stdin=subprocess.PIPE,stdout=stdout,stderr=stderr)
            try:
                client.stdin.write(b'alive\n');client.stdin.flush()
                pids=wait(lambda: json.loads((folder/'stdout.log').read_text()))
                if action=='eof': client.stdin.close()
                elif action=='ssh_client_killed': client.kill()
                # In the third case, leave the connection open without a heartbeat.
                client.wait(timeout=20)
                check=subprocess.run([*ssh,shlex.join(['python3','-c',REMOTE_CHECK,remote])],capture_output=True,timeout=28,check=True)
                receipt=json.loads(check.stdout)
                alive_code="from pathlib import Path; import json,sys; print(json.dumps([pid for pid in map(int,sys.argv[1:]) if (Path('/proc')/str(pid)/'stat').exists() and (Path('/proc')/str(pid)/'stat').read_text().rsplit(')',1)[1].split()[0]!='Z']))"
                observed=subprocess.run([*ssh,shlex.join(['python3','-c',alive_code,*map(str,pids)])],capture_output=True,timeout=10,check=True)
                remaining=json.loads(observed.stdout)
                expected='lease_expired' if action=='heartbeat_stopped' else 'owner_exited'
                passed=receipt.get('reason')==expected and receipt['cleanup']['status']=='confirmed' and not remaining
                record=dict(action=action,passed=passed,remote_directory=remote,pids=pids,remaining=remaining,
                            ssh_exit_code=client.returncode,process=receipt)
                write_json(folder/'RESULT.json',record)
                checks.append(record)
                if not passed: raise RuntimeError('SSH cleanup check failed: '+action)
            finally:
                if client.poll() is None:
                    client.kill();client.wait(timeout=5)
                if not client.stdin.closed:
                    client.stdin.close()
    after=hashlib.sha256(known.read_bytes()).hexdigest()
    result=dict(status='passed' if all(c['passed'] for c in checks) and before==after else 'failed',
                scope='real_ssh_diagnostic_processes',new_memory_measurements=False,checks=checks,known_hosts_unchanged=before==after)
    write_json(output/'RESULT.json',result)
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    result=verify(args.output.resolve())
    print(json.dumps(dict(status=result['status'],checks=[c['action'] for c in result['checks']]),ensure_ascii=False))
    raise SystemExit(0 if result['status']=='passed' else 1)
