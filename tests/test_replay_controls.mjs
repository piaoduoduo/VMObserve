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
    state.phase = 5;
    const last = navigation();
    assert.match(last, /第 6 \/ 6 步/);
    assert.match(last, /data-replay-direction="previous" data-course-step="4"\s*>/);
    assert.match(last, /href="\/labs\/3.3\?replay=stack"/);
    assert.doesNotMatch(last, /data-course-step="6"/);
  } finally {
    Object.assign(state, originalState);
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});
