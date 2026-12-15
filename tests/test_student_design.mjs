import {test} from 'node:test';
import assert from 'node:assert/strict';
import {codeStep, stripStep, withStep, verifiedSeries, traceChart, mountTrace} from '../work/vmobserve/web/student-trace.js';
import {createHash} from 'node:crypto';
import {validatePlan, compareDesign, designSummary, codeHash, mountDesign, watchStudentRun, runStudentCode} from '../work/vmobserve/web/student-design.js';

test('one-click grading binds cancellation and report to this submission', async () => {
  const report = liveReport();
  report.sources['lessons/demand/student.h'] = await codeHash('draft');
  const job = {id:'j', status:'completed', new_run_ids:['local--r']};
  const request = async (path, options) => {
    if (path === '/api/config') return {token:'token'};
    if (path === '/api/job') return job;
    if (path === '/api/report?id=local--r') return report;
    assert.equal(options.headers['X-VMObserve-Token'],'token');
    assert.equal(options.method,'POST');
    if (path === '/api/job/cancel') return JSON.parse(options.body);
    assert.equal(path,'/api/student/run');
    assert.deepEqual(JSON.parse(options.body),{code:'draft',rounds:2});
    return {id:'j'};
  };
  let stop;
  const submit = () => runStudentCode('draft',2,fn => { stop = fn; },request,async () => {});
  assert.equal((await submit()).report,report);
  assert.deepEqual(await stop(),{id:'j'});
  report.cases[0].data.condition.step_pages = 4;
  await assert.rejects(submit,/步长/);
  report.cases[0].data.condition.step_pages = 1;
  report.cases[0].parameters.repeat = 2;
  await assert.rejects(submit,/轮数/);
  report.status = job.status = 'failed';
  report.student_contract.status = 'compile_failed';
  assert.equal((await submit()).report.student_contract.status,'compile_failed');
  report.integrity.status = 'invalid';
  await assert.rejects(submit,/核实/);
  report.integrity.status = 'verified';
  report.sources['lessons/demand/student.h'] = 'wrong';
  await assert.rejects(submit,/核实/);
  job.status = 'cancelled';
  await assert.rejects(submit,/停止/);
  job.id = 'another';
  await assert.rejects(submit,/切换/);
});

const plan = {a:1, b:256, phase:'write_all', metric:'rss_kib', rounds:2, guess:'more', reason:'<b>预测</b>'};
const record = () => ({
  data_origin:'real_execution', status:'completed', integrity:{status:'verified'}, student_contract:{status:'passed'},
  environment:{page_bytes:4096}, original_report_sha256:'a'.repeat(64), sources:{'lessons/demand/student.h':'b'.repeat(64)},
  cases:[[1,2,12],[256,1,8],[1,1,4],[256,2,10]].map(([size,repeat,rss]) => ({
    suite:'course', id:'case-'+size+'-'+repeat, parameters:{requested_kib:size,repeat,course_code:'student'},
    integrity:'verified', status:'completed', validation:{status:'passed'},
    data:{condition:{requested_kib:size,page_bytes:4096,course_code:'student'},
      samples:[{phase:'write_all',mapping_present:true,rss_kib:rss,action_minor:0}]}
  }))
});

function liveReport(step = 1) {
  const report = {...record(), run_id:'r'};
  const template = report.cases[0];
  report.cases = [1,256,1024,16384].flatMap(size => [1,2].map(repeat => ({
    ...template,id:'c-'+size+'-'+repeat,parameters:{...template.parameters,requested_kib:size,repeat},
    data:{condition:{...template.data.condition,probe_version:3,step_pages:step,requested_kib:size},
      samples:['before_alloc','allocated','write_quarter','write_half','write_all','freed'].map((phase,i) =>
        ({phase,address:'1010',mapping_present:true,rss_kib:4,action_minor:0,action_major:0,written_positions:i,
          pagemap:{status:'available',pfn_access:'masked',entries:[{page_index:1,vaddr:'2000',expected_written:step===1 && i>1,
            present:i>1,raw_hex:'8000000000000000',pfn:null}]}}))}
  })));
  return report;
}

test('stride changes source once and charts distinguish target, residency and unknown PFN', () => {
  const original = 'static size_t course_touch';
  const text = withStep(withStep(original,2),4);
  assert.equal(codeStep(text),4);
  assert.equal(stripStep(text),original);
  assert.throws(() => withStep(original,3));
  const report = liveReport(4), cases = verifiedSeries(report);
  const html = traceChart(cases[0],1,'0');
  assert.match(html,/实测为 1，与预测不同/);
  assert.match(html,/权限受限/);
  assert.match(html,/否<\/td><td>1/);
  assert.match(html,/0x8000000000000000/);
  assert.doesNotMatch(html,/NaN|Infinity|0xnull/);
  const elements = new Map();
  const host = {replaceChildren(){},querySelector(s){
    if (!elements.has(s)) elements.set(s,{value:'0',addEventListener(k,fn){this[k]=fn;}});
    return elements.get(s);
  }};
  mountTrace(host, report, '0', verifiedSeries(liveReport()).map(c => ({...c,run_id:'baseline'})));
  assert.match(host.querySelector('[data-prior]').innerHTML,/baseline/);
  assert.match(host.querySelector('[data-trace-body]').innerHTML,/c-16384-1/);
  host.querySelector('[data-series]').value = '1';
  host.querySelector('[data-series]').change();
  assert.doesNotMatch(host.querySelector('[data-trace-body]').innerHTML,/你预测/);
  cases[0].data.samples[4].pagemap = {status:'unavailable',entries:[]};
  assert.match(traceChart(cases[0],1,'1'),/无法判定/);
  report.integrity.status = 'failed';
  assert.deepEqual(verifiedSeries(report),[]);
});

test('design compares by repeat, preserves zero, and uses the median of signed differences', () => {
  const report = record();
  const result = compareDesign(plan, report);
  assert.deepEqual(result.rows.map(row => row.delta), [4,-2]);
  assert.equal(result.hits,1);
  assert.equal(result.median,1);
  assert.equal(compareDesign({...plan,a:256,b:1},report).direction,'less');
  assert.equal(compareDesign({...plan,metric:'action_minor',guess:'same'},report).hits,2);
  assert.match(designSummary(plan,report), /&lt;b&gt;预测/);
});

test('design rejects unsupported settings and incomplete or ambiguous comparisons', () => {
  for (const change of [{a:256},{b:8},{phase:'freed'},{metric:'unknown'},{rounds:6},{guess:''},{reason:' '}])
    assert.throws(() => validatePlan({...plan,...change}));
  for (const mutate of [r=>r.cases.pop(), r=>r.cases.push(r.cases[0]), r=>r.integrity.status='failed',
    r=>r.student_contract.status='failed', r=>r.data_origin='synthetic', r=>r.cases[0].validation.status='failed',
    r=>r.cases[0].data.condition.page_bytes=8192, r=>r.cases[0].data.samples[0].rss_kib=null,
    r=>r.cases[0].data.samples[0].mapping_present=false, r=>r.cases[0].parameters.course_code='reference',
    r=>r.cases[0].data.samples.push(r.cases[0].data.samples[0])]) {
    const report = record();
    mutate(report);
    assert.throws(() => compareDesign(plan,report));
  }
  assert.throws(() => compareDesign({...plan,rounds:1},record()), /轮数/);
});

test('editor compares exact UTF-8 bytes, including trailing newlines', async () => {
  const code = '/* 测试 */\nreturn written;\n';
  assert.equal(await codeHash(code),createHash('sha256').update(code).digest('hex'));
  assert.notEqual(await codeHash(code),await codeHash(code.trim()));
});

function runWatcher() {
  const records = [], reports = new Map(), received = [], messages = [];
  let poll;
  const watcher = watchStudentRun({
    list:async () => [...records],
    read:async id => { if (!reports.has(id)) throw Error('unavailable'); return reports.get(id); },
    notify:text => messages.push(text),
    receive:(_, item) => received.push(item.id),
    schedule:fn => { poll = fn; }, cancel:() => { poll = null; }
  });
  const add = (id, status = 'completed') => {
    const report = record();
    report.run_id = id;
    report.status = status;
    report.sources['lessons/demand/student.h'] = createHash('sha256').update('draft').digest('hex');
    records.push({id, run_id:id, student_contract:true, status});
    reports.set(id,report);
    return report;
  };
  return {watcher,add,reports,records,received,messages, tick:async () => {
    const next = poll;
    poll = null;
    if (next) await next();
  }};
}

test('automatic matching skips old, broken, wrong-source, wrong-repeat and unfinished runs', async () => {
  const w = runWatcher();
  w.add('old');
  await w.watcher.start('draft',2);
  w.add('broken');
  w.reports.delete('broken');
  w.add('wrong').sources['lessons/demand/student.h'] = 'a'.repeat(64);
  w.add('short').cases = record().cases.filter(c => c.parameters.repeat === 1);
  w.add('damaged').integrity.status = 'failed';
  const last = w.add('new','running');
  await w.tick();
  assert.deepEqual(w.received,[]);
  last.status = w.records.at(-1).status = 'completed';
  await w.tick();
  await w.tick();
  assert.deepEqual(w.received,['new']);
});

test('failed grading still returns feedback and stale requests cannot replace manual selection', async () => {
  const w = runWatcher();
  await w.watcher.start('draft',2);
  const failed = w.add('failure','failed');
  failed.student_contract.status = 'compile_failed';
  failed.cases = [];
  await w.tick();
  assert.deepEqual(w.received,['failure']);
  await w.watcher.start('draft',2);
  const next = w.add('late');
  let finish;
  w.reports.set('late',new Promise(resolve => { finish = resolve; }));
  const pending = w.tick();
  await Promise.resolve();
  w.watcher.stop();
  finish(next);
  await pending;
  assert.deepEqual(w.received,['failure']);
});

test('automatic checks stop after the polling budget', async () => {
  const w = runWatcher();
  await w.watcher.start('draft',1);
  for (let i=0; i<61; i++) await w.tick();
  assert.match(w.messages.at(-1),/未找到匹配/);
  w.add('too-late');
  await w.tick();
  assert.deepEqual(w.received,[]);
});

test('saved plan restores commands; changing a record or code clears stale comparisons', async () => {
  const saved = globalThis.localStorage;
  const controls = new Map();
  const get = name => {
    if (!controls.has(name)) controls.set(name,{value:'',elements:{namedItem:get}, querySelector:get,
      addEventListener(event,handler){this[event]=handler;}, replaceChildren(){this.innerHTML='';}});
    return controls.get(name);
  };
  try {
    const notes = new Map();
    globalThis.localStorage = {getItem:k=>k.endsWith('-code')?'old code':k.includes('-analysis-')?notes.get(k):JSON.stringify(plan),
      setItem:(k,v)=>notes.set(k,v),removeItem:k=>notes.delete(k)};
    const bind = mountDesign(get('host'),true);
    assert.match(get('pre').textContent,/--repeats 2/);
    const report = record();
    bind(report);
    const compare = get('button').click;
    const output = get('.design-output');
    await compare();
    assert.match(output.innerHTML,/编辑器代码与实测源码不同/);
    get('[data-code]').input();
    assert.equal(output.innerHTML,'');
    report.sources['lessons/demand/student.h'] = await codeHash('old code');
    await compare();
    assert.match(output.innerHTML,/源码哈希一致/);
    get('textarea').value = '解释一';
    get('textarea').input();
    bind({...report,original_report_sha256:'c'.repeat(64)});
    await compare();
    assert.equal(get('textarea').value,'');
    bind(report);
    await compare();
    assert.equal(get('textarea').value,'解释一');
    const waiting = compare();
    bind(null);
    await waiting;
    assert.equal(output.innerHTML,'');
    get('form').input();
    assert.equal(get('.design-command').hidden,true);
  } finally {
    if (saved === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = saved;
  }
});
