import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {renderGroup3} from '../work/vmobserve/web/course-views.js';
import {renderBaseline, renderTHP} from '../work/vmobserve/web/memory-views.js';
import {renderSequence,historicalTrial} from '../work/vmobserve/web/sequence-view.js';
import {state,replayOriginLabel,sequenceBlocker,environmentNote} from '../work/vmobserve/web/ui.js';
import {renderHome} from '../work/vmobserve/web/curriculum.js';

test('3.2 compares only independent verified runs and links to the exact sequence case', async () => {
  const load = id => {
    const report = JSON.parse(readFileSync(new URL('../examples/' + id + '/report.json', import.meta.url), 'utf8'));
    report.integrity = {status:'verified'};
    for (const c of report.cases) c.integrity = 'verified';
    return report;
  };
  const a = load('20261118T013159.221864Z'), b = load('20261116T090129.522833Z');
  const c = a.cases.find(row => row.suite === 'sequence');
  const item = r => ({id:'example--' + r.run_id,run_id:r.run_id,group:'example',status:'completed',suites:['sequence']});
  const run = () => historicalTrial(a,c,[item(a),item(b)],true,async id => {
    assert.equal(id,item(b).id);
    return b;
  });
  assert.match(await run(), /预测与实测一致[\s\S]*历史实测[\s\S]*case=0&step=3/);
  const other = b.cases.filter(row => row.suite === 'sequence');
  other[0].integrity = 'failed';
  assert.match(await run(), /case=1&step=3/);
  b.integrity.status = 'failed';
  await assert.rejects(run,/没有找到/);
  b.integrity.status = 'verified';
  b.data_origin = 'synthetic';
  await assert.rejects(run,/没有找到/);
  c.data.samples[3].blocks[0].mapping.end = c.data.allocations[0];
  await assert.rejects(run,/不足/);
});

test('collection labels distinguish a verified new record from replay and missing tools', () => {
  const report = {run_id:'r',integrity:{status:'verified'},status:'completed',data_origin:'real_execution'};
  state.sessionRuns.add('local--r');
  try {
    assert.equal(replayOriginLabel(report,'local--r'),'本页新采集');
    assert.equal(replayOriginLabel(report,'example--r'),'内置实测回放');
    assert.equal(replayOriginLabel(report,'local--old'),'历史实测回放');
    report.integrity.status = 'failed';
    assert.doesNotMatch(replayOriginLabel(report,'local--r'),/新采集/);
    assert.match(sequenceBlocker({executor:'local',host_system:'Linux',sequence_missing:['strace']}),/strace/);
    assert.equal(sequenceBlocker({executor:'openeuler-vm',host_system:'Windows'}),'');
    assert.match(sequenceBlocker({executor:'local',host_system:'Windows'}),/回放模式/);
    assert.match(environmentNote({page_bytes:4096},{page_bytes:65536}),/环境不同/);
    assert.match(environmentNote({},{}),/信息不全/);
  } finally { state.sessionRuns.delete('local--r'); }
});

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

function withReplay(run, id = '20261126T124107.942264Z') {
  const content = {innerHTML: ''};
  const originalDocument = globalThis.document;
  const originalState = {...state};
  globalThis.document = {querySelector: selector => selector === '#content' ? content : null};
  try {
    const report = JSON.parse(readFileSync(new URL(`../examples/${id}/report.json`, import.meta.url), 'utf8'));
    Object.assign(state, {id: 'example--' + id, report, selected: 0, phase: 0, runs: [], config: {host_system: 'Windows'}});
    run(content, report);
  } finally {
    Object.assign(state, originalState);
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
}

test('3.3 renders one persistent step bar at the first, middle and last phases', () => {
  withReplay(content => {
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
    assert.match(content.innerHTML, /写完 A 段.*RSS/);
    assert.doesNotMatch(content.innerHTML, /class="action-sync-banner|class="step-curiosity"|class="step-takeaway"/);
    assert.equal((content.innerHTML.match(/class="code-trace-panel"/g) || []).length, 1);
    assert.match(content.innerHTML, /找映射大小和 RSS（smaps）/);
    assert.match(content.innerHTML, /本步写入位置<\/dt><dd>32,768 个/);
    assert.match(content.innerHTML, /本步进程次缺页<\/dt><dd>149 次/);
    assert.match(content.innerHTML, /case=demand512-1&amp;phase=write_quarter&amp;page=1#case-observation/);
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
    assert.match(content.innerHTML, /href="\/labs\/3\.3\?replay=stack"/);
    assert.match(content.innerHTML, /href="\/lesson#student-design"/);
    assert.doesNotMatch(content.innerHTML, /demand-visual-bar is-freed/);
    assert.equal((content.innerHTML.match(/id="original-demand"/g) || []).length, 1);
    assert.doesNotMatch(last, /data-course-step="6"/);
    assert.match(content.innerHTML, /目标映射大小<\/dt><dd>无映射/);
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>—/);
    assert.doesNotMatch(content.innerHTML, /本步写入位置<\/dt>/);
  });
});

test('3.3 follows the same virtual address and distinguishes absent, swapped, masked and missing evidence', () => {
  withReplay((content, report) => {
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
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>8 KiB/);
    state.phase = 2;
    const afterQuarter = renderTracker();
    assert.match(afterQuarter, /第 2 页（编号 #1）/);
    assert.match(afterQuarter, /is-action-lit/);
    assert.match(afterQuarter, /spot-card is-present is-flipped/);
    assert.match(afterQuarter, /本步刚驻留 0→1/);
    assert.match(afterQuarter, /这一步第一次写到这页，写入字符 A/);
    assert.match(afterQuarter, /已经驻留物理内存/);
    assert.match(afterQuarter, /写到 ¼（当前）<\/span>\s*<strong[^>]*>Present = 1 · PFN 0x[\da-f]+/);
    assert.match(content.innerHTML, /较上步 \+128 MiB/);
    state.phase = 3;
    renderGroup3();
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>262492 KiB[\s\S]*?较上步 \+128 MiB/);
    assert.match(content.innerHTML, /匿名大页<\/dt><dd>256 MiB/);

    const originalEntries = allocated.pagemap.entries;
    allocated.pagemap.entries = originalEntries.filter(entry => entry.page_index === 32768);
    const nextSegment = renderTracker();
    assert.match(nextSegment, /写到 ¼<\/span>\s*<strong[^>]*>Present = 1 · PFN 0x[\da-f]+<\/strong>\s*<span[^>]*>未包含实验写入位置/);
    assert.match(nextSegment, /这一步第一次写到这页，写入字符 B/);
    assert.doesNotMatch(nextSegment, /本步刚驻留 0→1/);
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

test('3.3 checks optional predictions after advancing, scoped to page, address, stage and run', () => {
  withReplay((content, report) => {
    let change;
    const host = {addEventListener(event, callback) { if (event === 'change') change = callback; }};
    document.querySelector = selector => selector === '#content' ? content
      : selector === '#demand-page-tracker' ? host : null;
    const render = (step, page = 32768) => {
      Object.assign(state, {phase: step, trackedPage: page});
      renderGroup3();
      return content.innerHTML;
    };
    const predict = value => {
      const key = content.innerHTML.match(/data-page-prediction="([^"]+)"/)[1];
      change({target: {dataset: {pagePrediction: key}, value}});
    };
    assert.match(render(1), /下一步写到 ¼，#32768 会怎样/);
    predict('11');
    assert.doesNotMatch(render(1), /你预测/);
    assert.match(content.innerHTML, /value="11" selected/);
    assert.doesNotMatch(render(2, 1), /你预测/);
    assert.match(render(2), /你预测 #32768 已驻留，已写到。本步已驻留，实验循环未写到。再看循环的写入范围/);
    predict('11');
    assert.match(render(3), /两项都与记录一致/);
    assert.doesNotMatch(render(4), /data-page-prediction|你预测/);
    assert.doesNotMatch(render(5), /data-page-prediction|你预测/);
    render(1);
    predict('');
    assert.doesNotMatch(render(2), /你预测/);
    const entries = report.cases[0].data.samples[3].pagemap.entries;
    entries.find(e => e.page_index === 32768).vaddr = 'ffff';
    assert.match(render(3), /无法核对两项预测/);
    assert.doesNotMatch(content.innerHTML, /两项都与记录一致/);
    state.report = structuredClone(report);
    assert.doesNotMatch(render(3), /你预测/);
  });
});

test('3.3 switching tracked page updates tracker in place without wiping replay notes or comparison', () => {
  const originalDocument = globalThis.document;
  const originalState = {...state};
  const worksheet = {};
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
    querySelector: selector => selector === '#content' ? content : selector === '#demand-page-tracker' ? trackerHost : selector === '.lesson-note-action a' ? worksheet : null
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
    assert.match(trackerHost.innerHTML, /class="tracker-sub">当前跟踪 #32768/);
    assert.doesNotMatch(trackerHost.innerHTML, /先看第 2 页/);
    assert.match(trackerHost.innerHTML, /写入循环还没走到这页/);
    assert.match(trackerHost.innerHTML, /本步刚驻留 0→1/);
    assert.match(trackerHost.innerHTML, /大页可能同时覆盖相邻位置/);
    assert.doesNotMatch(trackerHost.innerHTML, /is-action-lit/);
    assert.match(trackerHost.innerHTML, /写到 ¼（当前）<\/span>\s*<strong[^>]*>Present = 1 · PFN 0x[\da-f]+<\/strong>\s*<span[^>]*>未包含实验写入位置/);
    assert.equal(focused, true);
    assert.match(worksheet.href, /phase=write_quarter&page=32768#case-observation/);
    assert.match(content.innerHTML, /id="replay-notes"/);
    assert.match(content.innerHTML, /class="replay-comparison"/);
  } finally {
    Object.assign(state, originalState);
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('stack notes stay on this step and the final prompt distinguishes return from signal', () => {
  withReplay((content, report) => {
    for (const [index, signal] of [[4, 0], [5, 11], [6, 11]]) {
      assert.equal(report.cases[index].data.outcome.signal, signal);
      Object.assign(state, {tab: 'group3', selected: index, phase: 0});
      renderGroup3();
      assert.match(content.innerHTML, /栈映射大小<\/dt><dd>132 KiB/);
      assert.match(content.innerHTML, /class="stack-visual-bar/);
      state.phase = 1;
      renderGroup3();
      assert.match(content.innerHTML, /栈映射 RSS/);
      if (!signal) assert.match(content.innerHTML, /较上步 \+524 KiB/);
      state.phase = 2;
      renderGroup3();
      const html = content.innerHTML;
      assert.match(html, /<button[^>]+data-open-notes[^>]+aria-controls="replay-notes"/);
      assert.doesNotMatch(html, /href="\/lesson"|击毙|真正死因/);
      if (signal) assert.match(html, /终止信号 11 · SIGSEGV/);
      else {
        assert.match(html, /正常退出 · 退出码 0/);
        assert.doesNotMatch(html.slice(html.indexOf('id="sequence-result"')), /SIGSEGV|栈溢出/);
      }
    }
  }, '20261118T013159.221864Z');
});

test('3.3 shows validated pairs side by side before the optional evidence, including release', () => {
  withReplay((content, report) => {
    state.phase = 2;
    renderGroup3();
    const main = () => content.innerHTML.split('<details class="secondary-fold demand-policy"')[0];
    assert.match(main(), /class="policy-pair"/);
    assert.match(main(), /禁用大页.*128 MiB.*0 KiB.*32,768.*建议大页.*128 MiB.*128 MiB.*64/);
    assert.doesNotMatch(main(), /demand-prediction|demand-environments|action-sync-banner/);
    state.phase = 5;
    renderGroup3();
    assert.match(main(), /两组的原地址都已无映射/);
    assert.doesNotMatch(main(), /class="policy-pair"|class="demand-visual-bar/);
    state.phase = 2;
    report.cases = [report.cases[0]];
    renderGroup3();
    assert.doesNotMatch(main(), /class="policy-pair"|两组的原地址/);
    assert.match(main(), /仅展示当前组/);
    assert.match(main(), /目标映射 RSS<\/dt><dd>128 MiB/);
  }, '20261120T120355.446473Z');
});

test('3.3 requires an actual zero for a zero huge-page conclusion and rejects missing write counts', () => {
  withReplay((content, report) => {
    state.phase = 2;
    const [off, on] = report.cases.map(item => item.data.samples[2]);
    for (const invalid of [null, undefined, -1, '0']) {
      on.huge_kib = invalid;
      renderGroup3();
      assert.match(content.innerHTML, /缺少有效的 AnonHugePages 读数/);
      assert.doesNotMatch(content.innerHTML, /匿名大页驻留为 0 KiB/);
    }
    on.huge_kib = 0;
    renderGroup3();
    assert.match(content.innerHTML, /匿名大页驻留为 0 KiB/);
    on.mapping_present = 'false';
    renderGroup3();
    assert.match(content.innerHTML, /至少一组未记录映射状态/);
    assert.doesNotMatch(content.innerHTML, /匿名大页驻留为 0 KiB/);
    delete off.count;
    delete on.count;
    renderGroup3();
    assert.doesNotMatch(content.innerHTML, /class="policy-pair"/);
    assert.match(content.innerHTML, /仅展示当前组/);
  }, '20261120T120355.446473Z');
});

test('3.3 does not round partial residency to 100% or draw an impossible fraction', () => {
  withReplay((content, report) => {
    state.phase = 4;
    const sample = report.cases[0].data.samples[4];
    sample.rss_kib = sample.size_kib - 4;
    renderGroup3();
    assert.match(content.innerHTML, /已驻留 &gt; 99\.9%/);
    sample.rss_kib += 4;
    renderGroup3();
    assert.match(content.innerHTML, /已驻留 100%/);
    sample.rss_kib += 4;
    renderGroup3();
    assert.match(content.innerHTML, /RSS 超出目标映射大小/);
    assert.doesNotMatch(content.innerHTML, /class="demand-visual-bar"/);
  });
});

test('3.3 release reports absent, retained and controlled mappings without inventing an RSS of zero', () => {
  withReplay((content, report) => {
    state.phase = 5;
    renderGroup3();
    assert.match(content.innerHTML, /无映射/);
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>—/);
    assert.doesNotMatch(content.innerHTML, /归零|清零|通过 munmap|已被 munmap/);
    const last = report.cases[0].data.samples.at(-1);
    Object.assign(last, {mapping_present: true, rss_kib: 4, size_kib: 132});
    renderGroup3();
    assert.match(content.innerHTML, /映射仍保留/);
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>4 KiB/);
    assert.doesNotMatch(content.innerHTML, /映射已撤销|释放后映射撤销|已释放归零/);
    delete last.size_kib;
    renderGroup3();
    assert.match(content.innerHTML, /目标映射大小<\/dt><dd>—/);
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>4 KiB/);
    assert.doesNotMatch(content.innerHTML, /class="demand-visual-bar"/);
    delete last.mapping_present;
    renderGroup3();
    assert.match(content.innerHTML, /未记录释放后的映射状态/);
    assert.match(content.innerHTML, /目标映射 RSS<\/dt><dd>—/);
    assert.doesNotMatch(content.innerHTML, /旧地址已无映射|映射已撤销|映射仍保留/);
    report.cases[0].data.samples = report.cases[0].data.samples.slice(0, -1);
    renderGroup3();
    assert.match(content.innerHTML, /未记录释放后的映射状态|写完/);
  });
  withReplay(content => {
    state.phase = 5;
    renderGroup3();
    assert.match(content.innerHTML, /munmap\(reservation/);
    assert.doesNotMatch(content.innerHTML, /free 已通过|驻留清零|已释放归零/);
  }, '20261120T120355.446473Z');
});

test('3.2 heap extension and shrink use brk evidence, including the final summary', () => {
  withReplay((content, report) => {
    const {data} = report.cases.find(c => c.suite === 'sequence');
    const action = (result, line) => ({name:'brk', success:true, line, result, text:'brk(' + result + ') = ' + result});
    // Synthetic alternative to the two mmap calls in this sample.
    for (const phase of [2, 3, 4]) {
      const s = data.samples[phase];
      const heap = s.blocks[0].mapping;
      const size = [,,388,1412,132][phase];
      heap.size_kib = size;
      heap.end = (BigInt('0x' + heap.start) + BigInt(size * 1024)).toString(16);
      s.program_break = heap.end;
      for (const [index, block] of s.blocks.entries()) {
        block.address = (BigInt('0x' + heap.start) + BigInt([672,1712,263872][index])).toString(16);
        block.mapping = phase === 4 && index === 2 ? null : heap;
        block.mappings = block.mapping ? [heap] : [];
      }
      s.related_vma_count = 1;
      const entry = data.actions[phase - 1];
      entry.events = [action('0x' + heap.end, entry.begin_line + 1)];
      if (phase < 4) entry.allocation_source = 'extended_heap';
      state.phase = phase;
      renderSequence();
      assert.match(content.innerHTML, phase === 4 ? /brk.*缩小|brk.*回缩/ : /brk.*扩堆|brk.*扩大/);
      assert.doesNotMatch(content.innerHTML, /新增一块独立匿名|munmap 归还大块|大块已被 munmap|通过 mmap 单独申请/);
    }
    state.phase = 5;
    renderSequence();
    assert.match(content.innerHTML, /p3 的旧地址已无映射/);
    assert.doesNotMatch(content.innerHTML, /匿名映射已被/);
  }, '20261118T013159.221864Z');
});

test('3.2 does not ask for conclusions if the recorded smaps failed verification', () => {
  withReplay((content, report) => {
    const item = report.cases.find(c => c.suite === 'sequence');
    Object.assign(item, {data: null, integrity: 'failed', error: {message: item.artifacts.smaps}});
    for (const phase of [3, 5]) {
      state.phase = phase;
      renderSequence();
      assert.match(content.innerHTML, /smaps.*未通过校验/);
      assert.match(content.innerHTML, /topic=evidence/);
      assert.doesNotMatch(content.innerHTML, /三条结论|三条核心结论|conclusion-summary/);
    }
  }, '20261118T013159.221864Z');
});

function predictionReplay(id, render, check) {
  withReplay((content, report) => {
    report.integrity = {status:'verified'};
    let change;
    const picker = {dataset:{}, addEventListener(event, handler) { if (event === 'change') change = handler; }};
    document.querySelector = selector => selector === '#content' ? content :
      selector === '#memory-prediction' && content.innerHTML.includes('id="memory-prediction"') ? picker : null;
    const show = phase => {
      state.phase = phase;
      render();
      return content.innerHTML;
    };
    const answer = value => {
      picker.dataset.key = content.innerHTML.match(/id="memory-prediction" data-key="([^"]+)"/)[1].replaceAll('&quot;', '"');
      picker.value = value;
      change();
    };
    check(show, answer, report);
  }, id);
}

test('COW compares the same role across phases and checks a prediction against both measured PSS values', () => {
  predictionReplay('20261126T123621.058829Z', renderBaseline, (show, answer, report) => {
    assert.match(show(5), /父子 PSS 合计与刚 fork/);
    answer('more');
    assert.doesNotMatch(show(5), /与本轮记录一致/);
    assert.match(show(6), /与本轮记录一致。[\s\S]*16,384 KiB → 20,480 KiB/);
    const samples = report.cases[0].data.samples;
    samples[6].pss_kib = 9000;
    assert.match(show(7), /较本进程上次 \+2 MiB/);
    assert.match(show(7), /19,240 KiB/);
    samples[6].pss_kib = null;
    assert.match(show(7), /暂不判定/);
    assert.doesNotMatch(show(7), /与本轮记录一致|class="formula-callout"/);
  });
});

test('THP checks sparse RSS and full-write faults independently, withholding unverified feedback', () => {
  predictionReplay('20261203T120213.644315Z', renderTHP, (show, answer, report) => {
    assert.match(show(1), /请求大页组的目标映射 RSS/);
    answer('same');
    assert.match(show(2), /再核对两边的读数[\s\S]*64 KiB → 32,768 KiB/);
    state.selected = 1;
    assert.doesNotMatch(show(2), /你预测/);
    assert.match(show(1), /请求大页组的本步次缺页次数/);
    answer('less');
    assert.match(show(2), /与本轮记录一致[\s\S]*8,192 次 → 16 次/);
    report.integrity.status = 'failed';
    assert.match(show(2), /暂不判定/);
    report.integrity.status = 'verified';
    report.cases[3].data.condition.writes++;
    assert.match(show(2), /暂不判定/);
    show(1);
    answer('');
    assert.doesNotMatch(show(2), /你预测|暂不判定/);
  });
});

test('COW both roles distinguish no writes, partial writes and all pages written', () => {
  withReplay((content, report) => {
    const {data} = report.cases[0];
    const [parent, child] = data.samples.slice(-2);
    for (const [fraction, count] of [['0',0],['1/8',512],['1/4',1024],['1/2',2048],['1',4096]]) {
      Object.assign(data.cow, {fraction, written_pages: count, written_kib: count * 4});
      for (const s of [parent, child]) s.pss_kib = 8192 + 2 * count;
      for (const [i, e] of child.pagemap.entries.entries()) {
        e.expected_written = count > 0 && i % (4096 / count) === 0;
        e.pfn = e.expected_written ? (0x100000 + i).toString(16) : parent.pagemap.entries[i].pfn;
      }
      for (const phase of [6, 7]) {
        state.phase = phase;
        renderBaseline();
        const html = content.innerHTML;
        assert.match(html, new RegExp('共 4096 页，子进程改写了 ' + count + ' 页'));
        assert.doesNotMatch(html, /只复制被改写的 [^<]+ 页，|只复制被改写的 1 页/);
        if (count === 0) assert.doesNotMatch(html, /子进程（已改写）|改写完毕/);
        if (count === 4096) {
          assert.match(html, /全部改写/);
          assert.doesNotMatch(html, /未写页仍|未改写页继续|部分独占|其余未动页|改写部分页/);
        }
      }
    }
  }, '20261126T123621.058829Z');
});

test('single-sided THP keeps observed values without claiming matched controls', () => {
  withReplay((content, report) => {
    const pair = report.cases.slice(0,2);
    for (const [index, missing] of [[0,'请求大页'],[1,'关闭大页']]) {
      report.cases = [pair[index]];
      for (const phase of [0, 1, 2, 3]) {
        state.phase = phase;
        renderTHP();
        assert.ok(content.innerHTML.includes('缺少“' + missing + '”组'));
        assert.doesNotMatch(content.innerHTML, /两组虚拟范围完全一致|两组此时起点几乎一致|两组区域大小|两组代码与写入动作完全一致|写入动作两边一模一样|两组读回总和完全相等|class="thp-granularity-card"/);
        if (state.phase === 0) assert.match(content.innerHTML, /目标区域大小<\/dt><dd>32 MiB/);
        if (phase === 2) assert.match(content.innerHTML, index ? /请求大页 · RSS<\/dt><dd>32 MiB/ : /关闭大页 · RSS<\/dt><dd>64 KiB/);
        if (phase === 3) assert.match(content.innerHTML, /读回 16 个位置/);
      }
    }
  }, '20261203T120213.644315Z');
});

test('THP readback verifies sums at stride positions, not every byte', () => {
  withReplay((content, report) => {
    state.phase = 3;
    for (const selected of [0, 1]) {
      state.selected = selected;
      renderTHP();
      assert.doesNotMatch(content.innerHTML, /逐字节完全一致|证明大页对程序逻辑透明/);
      assert.match(content.innerHTML, /读回总和符合预期/);
      assert.ok(content.innerHTML.includes(state.selected ? '8192 个位置' : '16 个位置'));
    }
    report.cases[2].data.value_check = {sum:8191, ok:false};
    renderTHP();
    assert.match(content.innerHTML, /读回总和与预期不符/);
    assert.doesNotMatch(content.innerHTML, /两组读回总和均与预期/);
  }, '20261203T120213.644315Z');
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
    assert.match(content.innerHTML, /父子 RSS 相加[\s\S]*80 MiB/);
    assert.doesNotMatch(content.innerHTML, /128 MiB/);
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
    assert.match(content.innerHTML, /class="thp-granularity-card"/);
    assert.match(content.innerHTML, /较写入前 \+/);
    state.selected = 1;
    renderTHP();
    const fullWriteCard = content.innerHTML.match(/<div class="thp-granularity-card"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/)?.[0];
    assert.ok(fullWriteCard);
    assert.match(fullWriteCard, /每个基础页都写过/);
    assert.match(fullWriteCard, /驻留 32 MiB[\s\S]*次缺页 8192 次/);
    assert.match(fullWriteCard, /驻留 32 MiB，其中匿名大页 32 MiB · 次缺页 16 次/);
    assert.doesNotMatch(fullWriteCard, /邻页保持未分配/);

    // 验证 3.2 申请与 RSS 并排增量卡片 + 源码联动条
    Object.assign(state, {id: 'test--seq', report: seq, tab: 'sequence', selected: 0, phase: 3});
    renderSequence();
    assert.match(content.innerHTML, /累计申请块大小/);
    assert.match(content.innerHTML, /相关映射虚拟大小/);
    assert.match(content.innerHTML, /相关映射 RSS（去重）/);
    assert.match(content.innerHTML, /class="action-sync-banner is-lit"/);

    // 验证 3.3 虚拟-物理比例图、页标签图例、第 1 步预告、第 6 步释放收尾卡、以及栈增长红线水位图
    const demandReport = JSON.parse(readFileSync(new URL('../examples/20261126T124107.942264Z/report.json', import.meta.url), 'utf8'));
    Object.assign(state, {id: 'test--demand-vis', report: demandReport, tab: 'group3', selected: 0, phase: 0});
    renderGroup3();
    assert.match(content.innerHTML, /整进程 RSS<\/dt><dd>1472 KiB/);
    assert.doesNotMatch(content.innerHTML, /class="tracker-spotlight"/);
    Object.assign(state, {phase: 2});
    renderGroup3();
    assert.match(content.innerHTML, /class="demand-visual-bar"/);
    assert.match(content.innerHTML, /class="tracker-legend"/);
    assert.match(content.innerHTML, /class="tracker-history"/);
    assert.match(content.innerHTML, /其余分段边界页/);
    assert.match(content.innerHTML, /去做课内练习/);
    Object.assign(state, {phase: 5});
    renderGroup3();
    assert.match(content.innerHTML, /class="tracker-spotlight"/);
    assert.match(content.innerHTML, /本轮 smaps 中旧地址已无映射/);

    // 验证 COW 父子共享/分裂流向图与页号大白话
    Object.assign(state, {id: 'example--20261126T123621.058829Z', report: realCow, tab: 'baseline', selected: 0, phase: 7});
    renderBaseline();
    assert.match(content.innerHTML, /class="cow-flow-visual"/);
    assert.match(content.innerHTML, /第 1 页（#0）/);

    // 边界防假零：缺失 RSS 或缺失对比侧时展示 —，不冒充 0 KiB 或完整对比
    seqCase.data.samples[3].related_rss_kib = null;
    Object.assign(state, {id: 'test--seq-null', report: seq, tab: 'sequence', selected: 0, phase: 3});
    renderSequence();
    assert.match(content.innerHTML, /相关映射 RSS（去重）<\/dt><dd>—/);

    demandReport.cases[0].data.samples[2].rss_kib = null;
    Object.assign(state, {id: 'test--demand-null', report: demandReport, tab: 'group3', selected: 0, phase: 2});
    renderGroup3();
    assert.doesNotMatch(content.innerHTML, /class="demand-visual-bar"/);

    const missingPeerThp = JSON.parse(readFileSync(new URL('../examples/20261203T120213.644315Z/report.json', import.meta.url), 'utf8'));
    missingPeerThp.cases[0].data.samples = missingPeerThp.cases[0].data.samples.filter(s => s.phase !== 'after_write');
    Object.assign(state, {id: 'test--thp-missing', report: missingPeerThp, tab: 'thp', selected: 0, phase: 2});
    renderTHP();
    assert.match(content.innerHTML, /缺少完整对比采样/);
    assert.doesNotMatch(content.innerHTML, /class="thp-granularity-card"/);

    const css = readFileSync(new URL('../work/vmobserve/web/style.css', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /body:has\(\.sequence-tutorial,\s*\.focused-lesson\)\s*:is\([^)]*(#toggle-runs|\.rail-footer)/);
  } finally {
    Object.assign(state, originalState);
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});
