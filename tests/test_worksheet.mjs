import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {renderCourse} from '../work/vmobserve/web/course-views.js';
import {state} from '../work/vmobserve/web/ui.js';

test('worksheet preserves phase, isolates attempts and offers explicit legacy recovery', async () => {
  const key = 'vmobserve-demand-worksheet-v1';
  const store = new Map([[key, JSON.stringify({prediction: '以前的未绑定草稿', explanation: '', records: []})]]);
  const phases = ['before_alloc', 'allocated', 'write_quarter', 'write_half', 'write_all', 'freed'];
  const cases = [16384, 1].map(size => ({
    id: `course-${size}`, suite: 'course',
    parameters: {requested_kib: size, repeat: 1},
    status: 'completed', integrity: 'verified', validation: {status: 'passed'},
    data: {samples: phases.map(phase => ({phase, written_positions: 0, rss_kib: 0, action_minor: 0}))}
  }));
  const report = {
    run_id: 'test-run', data_origin: 'real_execution', environment: {system: 'Linux'}, cases,
    original_report_sha256: 'a'.repeat(64), sources: {'probe.c': 'b'.repeat(64)}, integrity: {status: 'verified'}
  };
  const globals = {...Object.fromEntries(['location', 'window', 'document', 'localStorage', 'fetch']
    .map(name => [name, globalThis[name]]))};
  let controls;
  const element = selector => {
    // The worksheet has its own <main class="lesson-page">. Only the replay page has #content.
    if (selector === '#content') return controls.get(selector) ?? null;
    if (!controls.has(selector)) controls.set(selector, {
      value: '', innerHTML: '', hidden: true, listeners: {},
      insertAdjacentHTML() {},
      replaceChildren() {},
      addEventListener(event, handler) { this.listeners[event] = handler; }
    });
    return controls.get(selector);
  };
  let visits = 0;
  async function open(size, phase = '', verification = false) {
    controls = new Map();
    globalThis.location = new URL(
      `http://localhost/lesson?run=local--test-run&case=course-${size}` + (phase ? `&phase=${phase}` : '')
        + (verification ? '&verification=1' : ''));
    element('h1').textContent = '实验笔记';
    const page = new URL('../work/vmobserve/web/lesson.js', import.meta.url);
    page.searchParams.set('visit', ++visits);
    await import(page.href);
  }

  try {
    globalThis.document = {querySelector: element, querySelectorAll: () => []};
    globalThis.window = {history: {replaceState(_state, _title, page) { globalThis.location = new URL(page); }}};
    globalThis.localStorage = {getItem: name => store.get(name), setItem: (name, value) => store.set(name, value)};
    globalThis.fetch = async path => Response.json(path.startsWith('/api/report?') ? report
      : path === '/api/runs' ? [] : {original_ps: null});

    await open(16384);
    assert.equal(element('#prediction').value, '');
    assert.equal(element('#restore-unbound').hidden, false);
    element('#lesson-phase').value = 'write_quarter';
    await element('#lesson-phase').listeners.change();
    assert.equal(location.searchParams.get('phase'), 'write_quarter');
    element('#prediction').value = '16 MiB 的预测';
    element('#prediction').listeners.input();

    await open(16384);
    assert.equal(element('#prediction').value, '16 MiB 的预测');
    assert.equal(element('#lesson-phase').value, 'write_quarter');
    assert.match(element('#worksheet-evidence').href, /step=2/);
    assert.match(element('#case-observation').innerHTML, /释放后<\/td><td>—/);
    element('#save-record').listeners.click();
    const [saved] = JSON.parse(store.get(key)).records;
    assert.equal(saved.prediction, '16 MiB 的预测');
    assert.equal(saved.evidence.phase, 'write_quarter');

    await open(1);
    assert.equal(element('#prediction').value, '');
    assert.equal(element('#lesson-phase').value, '');
    element('#restore-unbound').listeners.click();
    assert.equal(element('#prediction').value, '以前的未绑定草稿');

    await open(16384, 'write_half');
    assert.equal(element('#prediction').value, '16 MiB 的预测');
    assert.equal(element('#lesson-phase').value, 'write_half');
    assert.match(element('#worksheet-evidence').href, /step=3/);

    cases[0].parameters.course_code = 'student';
    // Changing the implementation also changes the original report identity.
    report.original_report_sha256 = 'b'.repeat(64);
    for (const [grade, validation, integrity] of [
      [undefined, 'passed', 'verified'], [{status: 'failed'}, 'passed', 'verified'],
      [{status: 'passed'}, 'deviation', 'verified'], [{status: 'passed'}, 'passed', 'failed']
    ]) {
      report.student_contract = grade;
      cases[0].validation.status = validation;
      report.integrity.status = integrity;
      await open(16384, 'write_quarter');
      assert.match(element('#error').textContent, /尚未通过/);
      element('#save-record').listeners.click();
      assert.equal(JSON.parse(store.get(key)).records.length, 1);
    }
    report.integrity.status = 'verified';
    await open(16384, 'write_quarter');
    assert.match(element('#worksheet-evidence').href, /step=2/);
    element('#save-record').listeners.click();
    assert.equal(JSON.parse(store.get(key)).records.at(-1).evidence.course_code, 'student');

    const failedRuns = [{
      id: 'external--rewrite', run_id: '20261203T113944.568417Z', distribution: 'Ubuntu 24.04.4 LTS',
      status: 'failed', student_contract: true, suites: ['course']
    }];
    const failedReport = {
      ...report, run_id: '20261203T113944.568417Z', status: 'failed',
      student_contract: {
        status: 'failed',
        checks: [
          {check: 'empty_stage', status: 'failed', returned: 1, limit: 1, memory_ok: false, offset: 0, actual_byte: 7, expected_byte: 54},
          {check: 'different_stride', status: 'failed', returned: 5, limit: 5, memory_ok: false, offset: 4096, actual_byte: 7, expected_byte: 165}
        ]
      }
    };
    globalThis.fetch = async path => Response.json(path === '/api/runs' ? failedRuns
      : path.startsWith('/api/report?id=external--rewrite') ? failedReport
      : path.startsWith('/api/report?') ? report : {original_ps: null});
    await open(16384, 'write_quarter');
    element('#student-run').value = 'external--rewrite';
    await element('#student-run').listeners.change();
    assert.match(element('#student-result').innerHTML, /54（0x36）是判题器为前阶段已写前缀留下的保护标记/);
    assert.match(element('#student-result').innerHTML, /165（0xA5）是未写入区域的保护填充值/);
    assert.doesNotMatch(element('#student-result').innerHTML, /引用该组/);

    const grade = failedReport.student_contract;
    grade.checks = [{check: 'extend_prefix', status: 'failed', memory_ok: true, returned: 2, limit: 3}];
    await element('#student-run').listeners.change();
    assert.match(element('#student-result').innerHTML, /累计位置数 3，实际返回 2/);
    grade.checks = [{check: 'different_stride', status: 'failed', memory_ok: false, stride: 65536,
      previous: 2, limit: 5, returned: 5, offset: 4096, actual_byte: 7, expected_byte: 165}];
    await element('#student-run').listeners.change();
    assert.match(element('#student-result').innerHTML, /4096 = 0 × 65536 \+ 4096.*写死了步长/);
    grade.checks = [];
    grade.status = 'compile_failed';
    await element('#student-run').listeners.change();
    assert.match(element('#student-result').innerHTML, /第一条编译错误/);
    grade.status = 'timeout';
    await element('#student-run').listeners.change();
    assert.match(element('#student-result').innerHTML, /循环变量是否每次都向 limit 前进/);

    cases[1].parameters.course_code = 'student';
    const repeat = {...cases[1], id: 'course-1-repeat-2', parameters: {...cases[1].parameters, repeat: 2}};
    cases.push(repeat);
    const passRun = {...failedRuns[0], id: 'local--test-run', run_id: 'test-run', status: 'completed'};
    report.student_contract = {status: 'passed', checks: []};
    globalThis.fetch = async path => Response.json(path === '/api/runs' ? [passRun]
      : path.startsWith('/api/report?') ? report : {original_ps: null});
    await open(1, 'write_half', true);
    await element('#student-refresh').listeners.click();
    assert.equal(element('#student-run').value,passRun.id);
    assert.equal(element('#lesson-phase').value,'write_half');
    assert.match(element('#worksheet-evidence').href, /^\/\?verification=1#.*case=1&step=3$/);
    let grid = element('#student-result').innerHTML;
    assert.match(grid, /case=course-16384&amp;verification=1#case-observation" aria-label="引用 16 MiB 第 1 轮"/);
    assert.match(grid, /case=course-1&amp;verification=1#case-observation" aria-label="引用 1 KiB 第 1 轮"/);
    assert.match(grid, /case=course-1-repeat-2&amp;verification=1#case-observation" aria-label="引用 1 KiB 第 2 轮"/);

    repeat.validation = {status: 'deviation'};
    await element('#student-run').listeners.change();
    grid = element('#student-result').innerHTML;
    assert.doesNotMatch(grid, /case=course-1-repeat-2/);
    assert.match(grid, /<td>1 KiB<\/td><td>2<\/td><td>有偏差<\/td>/);

    const originalState = {...state};
    try {
      controls.set('#content', {innerHTML: ''});
      Object.assign(state, {report, id: 'local--test-run', selected: 1, phase: 3});
      renderCourse();
      assert.match(element('#content').innerHTML, /case=course-1&amp;phase=write_half&amp;verification=1#case-observation/);
    } finally {
      controls.delete('#content');
      Object.assign(state, originalState);
    }

    const answer = {prediction: '导入的预测', explanation: '导入的解释', result_notes: '导入的结果', own_trial: '', extension: ''};
    const evidence = {selected_record: 'local--test-run', run_id: 'test-run', case_id: 'course-1',
      report_sha256: report.original_report_sha256, repeat: 1, requested_kib: 1, course_code: 'student', phase: 'write_half'};
    const archive = {schema_version: 'vmobserve.worksheet/v1', ...answer, answer_origin: 'ui_verification',
      assessment: 'not_graded', draft_selected_evidence: evidence,
      records: [{...answer, answer_origin: 'ui_verification', assessment: 'not_graded', evidence, saved_at: '2026-12-06T12:00:00Z'}]};
    async function importFile(value) {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      const input = element('#worksheet-file');
      input.files = [{size: text.length, text: async () => text}];
      await input.listeners.change({target: input});
    }
    await importFile(archive);
    assert.equal(element('#prediction').value, answer.prediction);
    assert.equal(element('#lesson-phase').value, 'write_half');
    assert.match(element('#worksheet-back').href, /verification=1#.*case=1&step=3$/);
    await open(1, '', true);
    assert.equal(element('#prediction').value, answer.prediction);
    assert.equal(element('#lesson-phase').value, 'write_half');
    element('#prediction').value = '保留本地修改';
    element('#prediction').listeners.input();
    await importFile(archive);
    assert.equal(element('#prediction').value, '保留本地修改');
    assert.match(element('#import-status').textContent, /新增 0.*跳过 1.*保留本地 1 份/);
    const bigger = {...evidence, case_id: 'course-16384', requested_kib: 16384, phase: 'write_all'};
    const biggerId = 'evidence:' + JSON.stringify([bigger.report_sha256, bigger.case_id]);
    const backup = {...archive, schema_version: 'vmobserve.worksheet-backup/v1', other_drafts: {
      [biggerId]: {
        ...answer, prediction: '大块预判草稿', phase: 'write_all', evidence: bigger
      }
    }};
    await importFile(backup);
    assert.match(element('#worksheet-draft-entries').innerHTML, /course-16384.*test-run[\s\S]*write_all[\s\S]*打开草稿/);
    await open(16384, '', true);
    assert.equal(element('#prediction').value, '大块预判草稿');
    assert.equal(element('#lesson-phase').value, 'write_all');
    await open(1, '', true);
    assert.equal(element('#prediction').value, '保留本地修改');
    element('#lesson-phase').value = 'write_quarter';
    await element('#lesson-phase').listeners.change();
    await importFile(backup);
    let reopened;
    location.assign = href => { reopened = new URL(href, location); };
    await element('#open-imported').listeners.click();
    assert.equal(reopened.searchParams.get('phase'), 'write_quarter');
    assert.equal(reopened.searchParams.get('case'), 'course-1');

    const originalCreate = URL.createObjectURL;
    const originalCreateElement = document.createElement;
    let content, fileName;
    URL.createObjectURL = blob => { content = blob; return originalCreate(blob); };
    document.createElement = () => ({click() { fileName = this.download; }});
    try {
      element('#export-notes').listeners.click();
      assert.equal(fileName, 'vmobserve-learning-notes.json');
      const teacherFile = JSON.parse(await content.text());
      assert.equal(teacherFile.schema_version, 'vmobserve.worksheet/v1');
      assert.equal(teacherFile.other_drafts, undefined);
      assert.equal(teacherFile.prediction, '保留本地修改');
      element('#backup-worksheet').listeners.click();
      assert.equal(fileName, 'vmobserve-worksheet-backup.json');
      const fullFile = JSON.parse(await content.text());
      assert.equal(fullFile.schema_version, 'vmobserve.worksheet-backup/v1');
      assert.equal(fullFile.other_drafts[biggerId].prediction, '大块预判草稿');
      assert.equal(fullFile.other_drafts[biggerId].evidence.phase, 'write_all');
    } finally {
      URL.createObjectURL = originalCreate;
      document.createElement = originalCreateElement;
    }

    const before = store.get(key + '-ui-test');
    await importFile('{ broken JSON');
    assert.match(element('#import-status').textContent, /不是有效的 JSON/);
    assert.equal(store.get(key + '-ui-test'), before);
    await importFile({...archive, draft_selected_evidence: {...evidence, source_sha256: {}}});
    assert.match(element('#import-status').textContent, /源码哈希/);
    assert.equal(store.get(key + '-ui-test'), before);
    const write = globalThis.localStorage.setItem;
    globalThis.localStorage.setItem = () => { throw Object.assign(new Error('quota'), {name: 'QuotaExceededError'}); };
    await importFile(archive);
    assert.match(element('#import-status').textContent, /本次未导入/);
    assert.equal(store.get(key + '-ui-test'), before);
    globalThis.localStorage.setItem = write;

    const actual = JSON.parse(readFileSync(new URL('../examples/20261126T124107.942264Z/report.json', import.meta.url)));
    const demand = actual.cases[0];
    cases.push({...demand, id: 'course-tracker', integrity: 'verified'});
    await open('tracker', 'write_quarter&page=32768', true);
    assert.equal(element('#worksheet-page').hidden, false);
    assert.match(element('#worksheet-page').textContent, /#32768.*Present = 1.*尚未写到/);
    assert.match(element('#worksheet-back').href, /step=2&page=32768$/);
    element('#prediction').value = '同页跟踪';
    element('#save-record').listeners.click();
    const savedPage = () => JSON.parse(store.get(key + '-ui-test')).records.at(-1).evidence.tracked_page;
    assert.deepEqual(savedPage(), {page_index: 32768, vaddr: '7feb7d1aa000',
      present: true, swapped: false, expected_written: false});
    await open('tracker', 'write_quarter', true);
    assert.equal(element('#worksheet-page').hidden, true);
    assert.equal(element('#prediction').value, '');
    await open('tracker', '', true);
    assert.match(element('#worksheet-back').href, /step=2&page=32768$/);
    element('#lesson-phase').value = 'write_half';
    await element('#lesson-phase').listeners.change();
    assert.match(element('#worksheet-page').textContent, /#32768.*Present = 1.*已写到/);
    assert.match(element('#worksheet-back').href, /step=3&page=32768$/);
    element('#save-record').listeners.click();
    assert.equal(savedPage().expected_written, true);
    element('#lesson-phase').value = 'freed';
    await element('#lesson-phase').listeners.change();
    assert.match(element('#worksheet-page').textContent, /回答只引用阶段数据/);
    element('#save-record').listeners.click();
    assert.equal(savedPage(), undefined);
    await open('tracker', 'allocated&page=0', true);
    assert.match(element('#worksheet-back').href, /step=1&page=0$/);
    await open('tracker', 'allocated&page=777', true);
    assert.match(element('#worksheet-page').textContent, /未采到 #777/);
    assert.doesNotMatch(element('#worksheet-back').href, /page=/);
  } finally {
    for (const [name, value] of Object.entries(globals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});
