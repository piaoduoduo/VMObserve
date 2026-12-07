"""Opt-in real collection lifecycle checks on the existing QEMU/SSH host.

A private TCP relay drops only this verifier's SSH connections. The VM, sshd,
trust settings, and unrelated sessions are left running.
"""
import argparse
import json
import os
from pathlib import Path
import select
import socket
import sys
import threading
import time
from types import SimpleNamespace
import uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'work'))
from vmobserve.common import read_json, write_json
from vmobserve.server import Workbench
from vmobserve.vm_transport import Transport


def wait(check, timeout=80):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        try:
            result=check()
            if result: return result
        except (OSError,ValueError,KeyError): pass
        time.sleep(.1)
    raise RuntimeError('timed out waiting for collection checkpoint')


class Relay:
    def __init__(self, port):
        self.port=port
        self.blocked=threading.Event()
        self.stopped=threading.Event()
        self.peers=[]
        self.lock=threading.Lock()
        self.listener=socket.socket()
        self.listener.bind(('127.0.0.1',0))
        self.listener.listen(8)
        self.listener.settimeout(.2)
        threading.Thread(target=self.serve,daemon=True).start()

    def serve(self):
        while not self.stopped.is_set():
            try: client,_=self.listener.accept()
            except socket.timeout: continue
            except OSError: return
            if self.blocked.is_set(): client.close();continue
            threading.Thread(target=self.forward,args=(client,),daemon=True).start()

    def forward(self, client):
        server=None
        try:
            server=socket.create_connection(('127.0.0.1',self.port),timeout=3)
            with self.lock: self.peers.extend([client,server])
            while not self.blocked.is_set() and not self.stopped.is_set():
                ready,_,_=select.select([client,server],[],[],.2)
                for source in ready:
                    data=source.recv(65536)
                    if not data: return
                    (server if source is client else client).sendall(data)
        except OSError: pass
        finally:
            for peer in (client,server):
                if peer: peer.close()

    def cut(self):
        self.blocked.set()
        with self.lock:
            for peer in self.peers:
                try: peer.shutdown(socket.SHUT_RDWR)
                except OSError: pass

    def close(self):
        self.cut();self.stopped.set();self.listener.close()


def started(identifier):
    folder=ROOT/'work/openeuler-vm/transfers'/identifier
    log=folder/'guest-run.log'
    return log.exists() and 'RUN_DIRECTORY=' in log.read_text('utf-8',errors='replace')


def verify(output):
    if sys.platform!='linux': raise ValueError('run on the Linux/WSL host of the existing VM')
    output.mkdir(parents=True,exist_ok=False)
    checks=[]
    for action in ('cancel','service_shutdown'):
        folder=output/action
        app=Workbench('openeuler-vm',jobs_root=folder/'jobs')
        job=app.start('complete')
        try:
            wait(lambda:started(job['id']))
            if action=='cancel':
                app.cancel(job['id']);app.worker.join(timeout=65)
            else: app.close()
            if app.worker.is_alive(): raise RuntimeError('collection cleanup did not finish')
            receipt=app.job
            passed=receipt['status']=='cancelled' and receipt['cleanup']['status']=='confirmed'
            restored=Workbench('openeuler-vm',jobs_root=folder/'jobs')
            restored.recover()
            passed=passed and restored.job['status']=='cancelled'
            record=dict(action=action,passed=passed,job=receipt,restarted_status=restored.job['status'])
            write_json(folder/'RESULT.json',record)
            checks.append(record)
            if not passed: raise RuntimeError('collection check failed: '+action)
        finally: app.close()

    state=Path(os.getenv('PROJ5_VM_STATE_DIR','/root/proj5-vm'))
    relay=Relay(int(os.getenv('PROJ5_VM_PORT','2226')))
    identifier='verify-'+uuid.uuid4().hex
    args=SimpleNamespace(vm_dir=ROOT/'work/openeuler-vm',state_dir=state,key=Path(os.getenv('PROJ5_VM_KEY',str(state/'id_ed25519'))),
                         port=relay.listener.getsockname()[1],transport_id=identifier,recover_transfer=None)
    transport=Transport(args)
    # The relay reaches the same verified guest; keep its existing host-key identity.
    alias=['-o','HostKeyAlias=[127.0.0.1]:'+str(relay.port)]
    transport.ssh=['ssh',*transport.options,*alias,'-p',str(args.port),'root@127.0.0.1']
    transport.scp=['scp',*transport.options,*alias,'-P',str(args.port)]
    results=[]
    errors=[]
    def collect():
        try: results.append(transport.collect(['--suite','all','--repeats','3']))
        except Exception as exc: errors.append(str(exc))
    def ready():
        if errors: raise RuntimeError(errors[0])
        return started(identifier)
    worker=threading.Thread(target=collect,daemon=True)
    try:
        worker.start()
        wait(ready)
        relay.cut()
        worker.join(timeout=65)
        if worker.is_alive() or results!=[4]: raise RuntimeError('lost SSH cleanup must stay pending')
        pending=read_json(transport.folder/'transfer.json')
        if pending['status']!='cleanup_pending': raise RuntimeError('unconfirmed SSH state was not retained')
        folder=output/'ssh_interruption'
        app=Workbench('openeuler-vm',jobs_root=folder/'jobs')
        journal=app.jobs_root/identifier
        journal.mkdir(parents=True)
        app.job=dict(id=identifier,target='openeuler-vm',mode='complete',status='cleanup_pending')
        write_json(journal/'job.json',app.job)
        write_json(journal/'process.json',{'status':'failed','exit_code':4,'cleanup':{'status':'confirmed'}})
        blocked=False
        try: app.start('sequence')
        except RuntimeError: blocked=True
        app.retry_recovery(identifier)
        app.worker.join(timeout=80)
        if app.worker.is_alive(): raise RuntimeError('recovery did not finish')
        passed=blocked and app.job['status']=='interrupted' and app.job['cleanup']['status']=='confirmed'
        record=dict(action='ssh_interruption',passed=passed,new_collection_blocked=blocked,pending=pending,recovered=app.job)
        write_json(folder/'RESULT.json',record)
        checks.append(record)
        app.close()
        if not passed: raise RuntimeError('SSH recovery did not confirm cleanup')
    finally: relay.close()
    result=dict(status='passed',scope='real_openeuler_collection_and_scoped_ssh_interruption',checks=checks)
    write_json(output/'RESULT.json',result)
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    result=verify(args.output.resolve())
    print(json.dumps(dict(status=result['status'],checks=[c['action'] for c in result['checks']])))
