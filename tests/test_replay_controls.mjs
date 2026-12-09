import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {renderGroup3} from '../work/vmobserve/web/course-views.js';
import {renderBaseline, renderTHP} from '../work/vmobserve/web/memory-views.js';
import {renderSequence} from '../work/vmobserve/web/sequence-view.js';
import {state} from '../work/vmobserve/web/ui.js';
import {renderHome} from '../work/vmobserve/web/curriculum.js';

test('home introduces the four stations in order without promising a fixed empirical result', () => {
  const originalDocument = globalThis.document;
  const content = {innerHTML: ''}, preview = {innerHTML: '', querySelectorAll: () => []}, picker = {};
  globalThis.document = {
    body: {classList: {add() {}}},
    querySelectorAll: () => [],
    querySelector: selector => ({'#content': content, '.featured-pagemap': preview, '#mobile-directory': picker})[selector] ?? null
  };
  try {
    renderHome();
    assert.match(content.innerHTML, /<h1>Linux 虚拟内存与请求分页实验台<\/h1>/);
    const roadmap = content.innerHTML.match(/<ol class="learning-roadmap">([\s\S]+?)<\/ol>/)?.[1];
    assert.ok(roadmap);
    assert.match(roadmap, /replay=sequence[\s\S]+replay=demand512[\s\S]+topic=baseline[\s\S]+topic=thp/);
    assert.doesNotMatch(roadmap, /纹丝不动|直接相差 512 倍/);
    assert.match(content.innerHTML, /3\.2 和 3\.3 可把本步回答和证据一起导成 HTML/);
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

function withDemandReplay(run) {
  const content = {innerHTML: ''};
  const originalDocument = globalThis.document;
  const originalState = {...state};
  globalThis.document = {querySelector: selector => selector === '#content' ? content : null};
  try {
    const report = JSON.parse(readFileSync(new URL('../examples/20261126T124107.942264Z/report.json', import.meta.url), 'utf8'));
    Object.assign(state, {report, selected: 0, phase: 0, runs: [], config: {host_system: 'Windows'}});
    run(content, report);
  } finally {
    Object.assign(state, originalState);
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
}

test('3.3 renders one persistent step bar at the first, middle and last phases', () => {
  withDemandReplay(content => {
    const navigation = () => {
      renderGroup3();
      const bars = content.innerHTML.match(/<nav class="seq-navigation"[^>]*>[\s\S]*?<\/nav>/g);
      assert.equal(bars?.length, 1);
      return bars[0];
    };
    const first = navigation();
    assert.match(first, /第 1 \/ 6 步/);
    assert.match(first, /data-replay-direction="previous" data-course-step="-1" disabled/);
    assert.match(first, /data-replay-direction="next" data-course-step="1"\s*>/);
    state.phase = 2;
    const middle = navigation();
    assert.match(middle, /第 3 \/ 6 步/);
    assert.match(middle, /data-replay-direction="previous" data-course-step="1"\s*>/);
    assert.match(middle, /data-replay-direction="next" data-course-step="3"\s*>/);
    assert.match(content.innerHTML, /下一步先猜：写到一半时，你选的页会驻留吗？[\s\S]+data-replay-direction="next"/);
    assert.match(content.innerHTML, /找映射大小和 RSS（smaps）/);
    assert.match(content.innerHTML, /本步写入位置<\/dt><dd>32,768 个/);
    assert.match(content.innerHTML, /本步进程次缺页<\/dt><dd>149 次/);
    assert.match(content.innerHTML, /case=demand512-1&amp;phase=write_quarter#case-observation/);
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>131420 KiB/);
    assert.match(content.innerHTML, /匿名大页<\/dt><dd>128 MiB/);
    state.phase = 3;
    navigation();
    assert.match(content.innerHTML, /本步写入位置<\/dt><dd>32,768 个/);
    assert.match(content.innerHTML, /本步进程次缺页<\/dt><dd>64 次/);
    state.phase = 5;
    const last = navigation();
    assert.match(last, /第 6 \/ 6 步/);
    assert.match(last, /data-replay-direction="previous" data-course-step="4"\s*>/);
    assert.match(last, /href="\/#topic=baseline"/);
    assert.match(content.innerHTML, /href="\/labs\/3.3\?replay=stack">选做/);
    assert.doesNotMatch(last, /data-course-step="6"/);
    assert.match(content.innerHTML, /目标映射大小<\/dt><dd>无映射/);
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>—/);
    assert.doesNotMatch(content.innerHTML, /本步写入位置<\/dt>/);
  });
});

test('3.3 follows the same virtual address and distinguishes absent, swapped, masked and missing evidence', () => {
  withDemandReplay((content, report) => {
    const samples = report.cases.find(item => item.id === 'demand512-1').data.samples;
    const renderTracker = () => {
      renderGroup3();
      const tracker = content.innerHTML.match(/<section class="page-tracker"[\s\S]*?<\/section>/)?.[0];
      assert.ok(tracker);
      return tracker;
    };
    const allocated = samples.find(sample => sample.phase === 'allocated');
    const quarter = samples.find(sample => sample.phase === 'write_quarter');
    const half = samples.find(sample => sample.phase === 'write_half');
    const full = samples.find(sample => sample.phase === 'write_all');
    state.phase = 1;
    const original = renderTracker();
    assert.match(original, /第 2 页（编号 #1）/);
    assert.match(original, /还没驻留物理内存/);
    assert.match(original, /tracker-stage is-absent is-now" aria-current="step">\s*<span[^>]*>申请后（当前）<\/span>\s*<strong[^>]*>Present = 0 · 采样时未驻留/);
    assert.doesNotMatch(original, /Present = 1 · PFN 0x[\da-f]+/);
    assert.match(original, /写到 ¼<\/span>\s*<strong[^>]*>进入这一步后查看/);
    assert.match(content.innerHTML, /本次采样的 RSS 为 8 KiB/);
    state.phase = 2;
    const afterQuarter = renderTracker();
    assert.match(afterQuarter, /第 2 页（编号 #1）/);
    assert.match(afterQuarter, /is-action-lit/);
    assert.match(afterQuarter, /spot-card is-present is-flipped/);
    assert.match(afterQuarter, /本步刚驻留 0→1/);
    assert.match(afterQuarter, /已经驻留物理内存/);
    assert.match(afterQuarter, /写到 ¼（当前）<\/span>\s*<strong[^>]*>Present = 1 · PFN 0x[\da-f]+/);
    assert.match(content.innerHTML, /较上步 \+128 MiB/);
    state.phase = 3;
    renderGroup3();
    assert.match(content.innerHTML, /RSS 为 262492 KiB。较上一步增加 128 MiB。其中 256 MiB 来自匿名大页/);

    const originalEntries = allocated.pagemap.entries;
    allocated.pagemap.entries = originalEntries.filter(entry => entry.page_index === 32768);
    const nextSegment = renderTracker();
    assert.match(nextSegment, /写到 ¼<\/span>\s*<strong[^>]*>Present = 1 · PFN 0x[\da-f]+<\/strong>\s*<span[^>]*>未包含实验写入位置/);
    allocated.pagemap.entries = originalEntries;

    for (const sample of [allocated, quarter, half, full]) {
      sample.pagemap.entries = sample.pagemap.entries.filter(entry => entry.page_index === 0);
    }
    allocated.pagemap.pfn_access = 'masked';
    allocated.pagemap.entries[0].pfn = 'deadbeef';
    quarter.pagemap.entries[0].vaddr = 'ffff';
    half.pagemap.entries[0].present = false;
    half.pagemap.entries[0].swapped = true;
    full.pagemap.status = 'unavailable';
    const partial = renderTracker();
    assert.match(partial, /申请后<\/span>\s*<strong[^>]*>Present = 1 · PFN 不可见/);
    assert.doesNotMatch(partial, /deadbeef/);
    assert.match(partial, /写到 ¼<\/span>\s*<strong[^>]*>该地址无采样/);
    assert.match(partial, /写到 ½（当前）<\/span>\s*<strong[^>]*>Present = 0 · 已换出（Swapped = 1）/);
    assert.match(partial, /写完<\/span>\s*<strong[^>]*>进入这一步后查看/);
    state.phase = 4;
    assert.match(renderTracker(), /写完（当前）<\/span>\s*<strong[^>]*>该地址无采样/);

    for (const sample of samples) delete sample.pagemap;
    renderGroup3();
    assert.doesNotMatch(content.innerHTML, /id="demand-page-tracker"/);
  });
});

test('3.3 switching tracked page updates tracker in place without wiping replay notes or comparison', () => {
  const originalDocument = globalThis.document;
  const originalState = {...state};
  let trackerClick = null;
  let focused = false;
  const trackerHost = {
    innerHTML: '',
    addEventListener(event, handler) { if (event === 'click') trackerClick = handler; },
    querySelector(selector) {
      return selector === '[aria-pressed="true"]' ? {focus() { focused = true; }} : null;
    }
  };
  const content = {innerHTML: ''};
  globalThis.document = {
    querySelector: selector => selector === '#content' ? content : selector === '#demand-page-tracker' ? trackerHost : null
  };
  try {
    const report = JSON.parse(readFileSync(new URL('../examples/20261126T124107.942264Z/report.json', import.meta.url), 'utf8'));
    Object.assign(state, {id: 'example--20261126T124107.942264Z', report, selected: 0, phase: 2, runs: [], config: {host_system: 'Windows'}});
    renderGroup3();
    content.innerHTML += '<details class="replay-comparison"></details><details class="replay-notes" id="replay-notes"></details>';
    assert.ok(trackerClick);
    trackerClick({target: {closest: () => ({dataset: {trackPage: '32768'}})}});
    assert.match(trackerHost.innerHTML, /#32768 B 段首/);
    assert.match(trackerHost.innerHTML, /第 32769 页（编号 #32768）/);
    assert.match(trackerHost.innerHTML, /写到 ¼（当前）<\/span>\s*<strong[^>]*>Present = 1 · PFN 0x[\da-f]+<\/strong>\s*<span[^>]*>未包含实验写入位置/);
    assert.equal(focused, true);
    assert.match(content.innerHTML, /id="replay-notes"/);
    assert.match(content.innerHTML, /class="replay-comparison"/);
  } finally {
    Object.assign(state, originalState);
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('COW, THP and 3.2 prompts and takeaways stay grounded in measured evidence and diagnosis', () => {
  const originalDocument = globalThis.document;
  const originalState = {...state};
  const content = {innerHTML: ''};
  globalThis.document = {querySelector: selector => selector === '#content' ? content : null};
  try {
    const legacyCow = JSON.parse(readFileSync(new URL('../examples/20261119T162730.157977Z/report.json', import.meta.url), 'utf8'));
    Object.assign(state, {id: 'example--20261119T162730.157977Z', report: legacyCow, tab: 'baseline', selected: 0, phase: 4, runs: [], config: {host_system: 'Windows'}});
    renderBaseline();
    assert.doesNotMatch(content.innerHTML, /8 页父子 PFN|PFN 完全相同/);

    const realCow = JSON.parse(readFileSync(new URL('../examples/20261126T123621.058829Z/report.json', import.meta.url), 'utf8'));
    Object.assign(state, {id: 'example--20261126T123621.058829Z', report: realCow, phase: 4});
    renderBaseline();
    assert.match(content.innerHTML, /刚 fork · 父子均未改写/);
    assert.match(content.innerHTML, /固定抽样 8 页/);
    assert.match(content.innerHTML, /同 PFN 共享：<strong>8<\/strong>/);
    state.phase = 7;
    renderBaseline();
    assert.match(content.innerHTML, /fork 后 · 子进程改写 1\/4/);
    assert.match(content.innerHTML, /父进程 PFN[\s\S]+子进程 PFN/);
    assert.match(content.innerHTML, /异 PFN 分裂：<strong>2<\/strong>/);
    assert.match(content.innerHTML, /href="\/#topic=thp"/);

    const failedCow = JSON.parse(readFileSync(new URL('../examples/20261126T123621.058829Z/report.json', import.meta.url), 'utf8'));
    failedCow.cases[0].parameters.mib = 64;
    failedCow.cases[0].validation.status = 'failed';
    failedCow.cases[0].data.value_check.initial_read_sum = 1;
    failedCow.diagnosis.findings = [{rule: 'incomplete_evidence', confidence: 'insufficient_evidence', title: '本次实验证据不足', explanation: '校验失败', evidence: [{case_id: 'baseline-16MiB-1'}]}];
    Object.assign(state, {id: 'test--failed-cow', report: failedCow, tab: 'baseline', selected: 0, phase: 1});
    renderBaseline();
    assert.doesNotMatch(content.innerHTML, /统统指向同一张“共享零页”|全指向系统共用的“共享零页”/);
    assert.match(content.innerHTML, /不作为共享零页或写时复制的确认结论/);
    state.phase = 4;
    failedCow.cases[0].data.samples[4].rss_kib = 65536;
    renderBaseline();
    assert.match(content.innerHTML, /64 MiB/);
    assert.match(content.innerHTML, /128 MiB/);
    assert.doesNotMatch(content.innerHTML, /16 MiB（RSS）/);

    const thp = JSON.parse(readFileSync(new URL('../examples/20261119T162831.720565Z/report.json', import.meta.url), 'utf8'));
    thp.cases[1].data.samples[1].rss_kib = 64;
    thp.cases[1].data.samples[1].huge_kib = 0;
    Object.assign(state, {id: 'test--thp-zero', report: thp, tab: 'thp', selected: 0, phase: 2});
    renderTHP();
    assert.doesNotMatch(content.innerHTML, /512 倍|Present = 1/);
    assert.match(content.innerHTML, /未观察到匿名大页驻留差异/);

    const seq = JSON.parse(readFileSync(new URL('../examples/20261118T013159.221864Z/report.json', import.meta.url), 'utf8'));
    const seqCase = seq.cases.find(c => c.id === 'sequence-1');
    seqCase.data.actions[0].allocation_source = 'no_memory_syscall';
    Object.assign(state, {id: 'test--seq', report: seq, tab: 'sequence', selected: 0, phase: 1});
    renderSequence();
    assert.match(content.innerHTML, /未触发新的 brk\/mmap 调用/);
    assert.doesNotMatch(content.innerHTML, /优先通过 brk 向上扩堆/);

    const thpPagemap = JSON.parse(readFileSync(new URL('../examples/20261203T120213.644315Z/report.json', import.meta.url), 'utf8'));
    Object.assign(state, {id: 'example--20261203T120213.644315Z', report: thpPagemap, tab: 'thp', selected: 0, phase: 2});
    renderTHP();
    assert.match(content.innerHTML, /有 4 个未写的邻页/);
    assert.match(content.innerHTML, /抽样 PFN 符合 2 MiB 对齐关系/);
    assert.match(content.innerHTML, /512 倍/);

    const css = readFileSync(new URL('../work/vmobserve/web/style.css', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /body:has\(\.sequence-tutorial,\s*\.focused-lesson\)\s*:is\([^)]*(#toggle-runs|\.rail-footer)/);
  } finally {
    Object.assign(state, originalState);
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});
