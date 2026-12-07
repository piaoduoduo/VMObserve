"""Opt-in native-host VM job cancellation and hard service-exit checks."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
from urllib.request import ProxyHandler, Request, build_opener
import re

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'work'))
from vmobserve.common import write_json
from vmobserve.server import Workbench
from verify_collection_recovery import started, wait


def verify(output):
    output.mkdir(parents=True,exist_ok=False)
    checks=[]
    for action in ('cancel','service_shutdown'):
        folder=output/action
        app=Workbench('openeuler-vm',jobs_root=folder/'jobs')
        job=app.start('complete')
        try:
            wait(lambda:started(job['id']))
            if action=='cancel': app.cancel(job['id']);app.worker.join(timeout=70)
            else: app.close()
            if app.worker.is_alive(): raise RuntimeError('host cleanup did not finish')
            if app.job['status']!='cancelled' or app.job['cleanup']['status']!='confirmed':
                raise RuntimeError('host did not confirm cancelled collection: '+json.dumps(app.job))
            record=dict(action=action,passed=True,job=app.job)
            write_json(folder/'RESULT.json',record);checks.append(record)
        finally: app.close()

    opener=build_opener(ProxyHandler({}))
    journal=output/'hard_service_exit/jobs'
    children=[]
    def launch(name):
        stdout=(output/(name+'.stdout.log')).open('wb');stderr=(output/(name+'.stderr.log')).open('wb')
        proc=subprocess.Popen([sys.executable,'-B','-u',str(ROOT/'work/launch.py'),'--executor','openeuler-vm',
                               '--port','0','--jobs-dir',str(journal)],stdout=stdout,stderr=stderr)
        children.append((proc,stdout,stderr))
        url=wait(lambda:re.search(r'http://127\.0\.0\.1:\d+', (output/(name+'.stdout.log')).read_text('utf-8')))
        return proc,url[0]
    def get(base,route):
        with opener.open(base+route,timeout=5) as response: return json.load(response)
    try:
        proc,base=launch('before')
        token=get(base,'/api/config')['token']
        with opener.open(Request(base+'/api/run',data=b'{"mode":"complete"}',headers={
            'Content-Type':'application/json','X-VMObserve-Token':token}),timeout=5) as response:
            job=json.load(response)
        wait(lambda:started(job['id']))
        proc.kill();proc.wait(timeout=5)
        _,base=launch('after')
        def recovered():
            value=get(base,'/api/job')
            return value if value and value['status'] not in ('running','recovering','cancelling') else None
        result=wait(recovered,timeout=100)
        if result['status']!='interrupted' or result['cleanup']['status']!='confirmed':
            raise RuntimeError('hard-exit recovery did not confirm cleanup: '+json.dumps(result))
        record=dict(action='hard_service_exit',passed=True,job=result)
        write_json(output/'hard_service_exit/RESULT.json',record);checks.append(record)
    finally:
        for proc,stdout,stderr in children:
            if proc.poll() is None: proc.terminate();proc.wait(timeout=40)
            stdout.close();stderr.close()
    result=dict(status='passed',scope='native_host_real_vm_jobs',platform=sys.platform,checks=checks)
    write_json(output/'RESULT.json',result)
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    result=verify(args.output.resolve())
    print(json.dumps(dict(status=result['status'],checks=[c['action'] for c in result['checks']])))
