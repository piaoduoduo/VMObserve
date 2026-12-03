import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {renderGroup3} from '../work/vmobserve/web/course-views.js';
import {state} from '../work/vmobserve/web/ui.js';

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
    assert.match(content.innerHTML, /本步写入位置<\/dt><dd>32,768 个/);
    assert.match(content.innerHTML, /本步进程次缺页<\/dt><dd>149 次/);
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
    assert.match(last, /href="\/labs\/3.3\?replay=stack"/);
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
    assert.match(original, /tracker-stage is-absent is-now" aria-current="step">\s*<span[^>]*>申请后（当前）<\/span>\s*<strong[^>]*>Present = 0 · 采样时未驻留/);
    assert.match(original, /Present = 1 · PFN 0x[\da-f]+/);
    assert.match(content.innerHTML, /本次采样的 RSS 为 8 KiB/);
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
    assert.match(partial, /写完<\/span>\s*<strong[^>]*>该地址无采样/);

    for (const sample of samples) delete sample.pagemap;
    renderGroup3();
    assert.doesNotMatch(content.innerHTML, /id="demand-page-tracker"/);
  });
});
