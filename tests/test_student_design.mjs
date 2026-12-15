import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {validatePlan, compareDesign, designSummary, codeHash, mountDesign} from '../work/vmobserve/web/student-design.js';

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

test('saved plan restores commands; changing a record or code clears stale comparisons', async () => {
  const saved = globalThis.localStorage;
  const controls = new Map();
  const get = name => {
    if (!controls.has(name)) controls.set(name,{value:'',elements:{namedItem:get}, querySelector:get,
      addEventListener(event,handler){this[event]=handler;}, replaceChildren(){this.innerHTML='';}});
    return controls.get(name);
  };
  try {
    globalThis.localStorage = {getItem:k=>k.endsWith('-code')?'old code':JSON.stringify(plan),setItem(){}};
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
