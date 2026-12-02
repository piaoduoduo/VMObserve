import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {renderGroup3} from '../work/vmobserve/web/course-views.js';
import {state} from '../work/vmobserve/web/ui.js';

test('3.3 renders one persistent step bar at the first, middle and last phases', () => {
  const content = {innerHTML: ''};
  const originalDocument = globalThis.document;
  const originalState = {...state};
  globalThis.document = {querySelector: selector => selector === '#content' ? content : null};
  try {
    const report = JSON.parse(readFileSync(new URL('../examples/20261126T124107.942264Z/report.json', import.meta.url), 'utf8'));
    Object.assign(state, {report, selected: 0, phase: 0, runs: [], config: {host_system: 'Windows'}});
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
  } finally {
    Object.assign(state, originalState);
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});
