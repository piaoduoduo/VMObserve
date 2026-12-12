import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCodeTrace,
  renderCodeTracePanel,
  renderStepPrompt,
  renderStepTakeaway,
  renderOriginalLabBrief,
  renderCowContextBadges,
  renderActionSyncBanner,
  isCodeTraceOpen,
  setCodeTraceOpen
} from '../work/vmobserve/web/code-trace.js';

test('sequence 源码追踪：6 步高亮推进并动态标注实测指针地址', () => {
  const allocations = ['55aabbcc02a0', '0x7f1122330010', '7f112222f010'];

  // 第 1 步（index 0）：申请前，尚无指针注解
  const t0 = buildCodeTrace('sequence', 0, { allocations });
  assert.equal(t0.lines[2].state, 'current');
  assert.equal(t0.lines[3].state, 'upcoming');
  assert.equal(t0.lines[3].note, '');

  // 第 4 步（index 3）：第三次 malloc(1 MiB)，前两次已执行且带地址，当前行高亮第 6 行
  const t3 = buildCodeTrace('sequence', 3, { allocations });
  assert.equal(t3.lines[3].state, 'done');
  assert.equal(t3.lines[3].note, 'p1 = 0x55aabbcc02a0');
  assert.equal(t3.lines[4].state, 'done');
  assert.equal(t3.lines[4].note, 'p2 = 0x7f1122330010');
  assert.equal(t3.lines[5].state, 'current');
  assert.equal(t3.lines[5].note, 'p3 = 0x7f112222f010');
  assert.equal(t3.lines[6].state, 'upcoming');

  // 第 5 步（index 4）：释放后
  const t4 = buildCodeTrace('sequence', 4, { allocations });
  assert.equal(t4.lines[6].state, 'current');
  assert.match(t4.lines[6].note, /释放后/);
});

test('demand512 与 demand512-thp 源码追踪：区分默认 malloc 与受控 madvise/prctl', () => {
  const tDefault = buildCodeTrace('demand512', 'write_quarter');
  assert.match(tDefault.title, /demand\.c/);
  assert.equal(tDefault.lines[2].state, 'done');
  assert.equal(tDefault.lines[4].state, 'current');

  const tCtrl = buildCodeTrace('demand512-thp', 'allocated', {
    thpAdvice: 'on',
    processThp: 'disable'
  });
  assert.match(tCtrl.title, /group3_demand\.c/);
  assert.match(tCtrl.lines[1].code, /PR_SET_THP_DISABLE, 1/);
  assert.match(tCtrl.lines[3].code, /MADV_HUGEPAGE/);
  assert.equal(tCtrl.lines[2].state, 'current');
  assert.equal(tCtrl.lines[3].state, 'current');
});

test('stack 源码追踪：体现动态栈上限、栈帧大小与 wait4 回收', () => {
  const t = buildCodeTrace('stack', 2, { limitKib: 256, frameBytes: 16384 });
  assert.match(t.lines[1].code, /256 KiB/);
  assert.match(t.lines[3].code, /buf\[16384\]/);
  assert.match(t.lines[7].code, /wait4/);
  assert.equal(t.lines[7].state, 'current');
  assert.equal(t.lines[1].state, 'done');
});

test('cow 源码追踪：区分父/子视角与零改写对照分支', () => {
  const tChild = buildCodeTrace('cow', 'child_write', {
    mib: 16,
    fraction: '1/4',
    role: 'child'
  });
  assert.equal(tChild.lines[8].state, 'current');
  assert.match(tChild.lines[8].code, /p\[i \* page\].*改写 1\/4/);
  assert.match(tChild.lines[10].note, /子进程（已改写）/);

  const tZero = buildCodeTrace('cow', 'child_write', {
    mib: 16,
    fraction: '0',
    role: 'parent'
  });
  assert.match(tZero.lines[8].code, /改写比例为 0/);
  assert.match(tZero.lines[10].note, /父进程（未改写）/);
  const childZero = buildCodeTrace('cow', 'child_write', { fraction: '0', role: 'child' });
  assert.match(childZero.lines[10].note, /子进程（未改写）/);
  assert.doesNotMatch(childZero.caption, /改写完毕/);
});

test('thp 源码追踪：体现预留对齐两步与 sparse/full 写入步长', () => {
  const tSparse = buildCodeTrace('thp', 2, { pattern: 'sparse' });
  assert.match(tSparse.lines[1].code, /PROT_NONE/);
  assert.match(tSparse.lines[2].code, /align_up/);
  assert.match(tSparse.lines[5].code, /2 \* MiB/);
  assert.equal(tSparse.lines[5].state, 'current');
  assert.equal(tSparse.lines[6].state, 'current');

  const tFull = buildCodeTrace('thp', 3, { pattern: 'full' });
  assert.match(tFull.lines[5].code, /off \+= page/);
  assert.equal(tFull.lines[5].state, 'done');
  assert.equal(tFull.lines[8].state, 'current');
});

test('折叠源码面板跨步骤保持展开状态', () => {
  const trace = buildCodeTrace('sequence', 2, { allocations: ['55a0', '7f10', '7f20'] });
  setCodeTraceOpen(false);
  assert.equal(isCodeTraceOpen(), false);
  assert.doesNotMatch(renderCodeTracePanel(trace), /<details class="code-trace-panel" open/);

  setCodeTraceOpen(true);
  assert.equal(isCodeTraceOpen(), true);
  assert.match(renderCodeTracePanel(trace), /<details class="code-trace-panel" open/);
  setCodeTraceOpen(false);
});

test('HTML 渲染助手：折叠面板结构完整、含当前行预览且正确转义特殊字符', () => {
  const trace = buildCodeTrace('sequence', 1, { allocations: ['55<script>'] });
  const panelHtml = renderCodeTracePanel(trace);
  assert.match(panelHtml, /<details class="code-trace-panel"/);
  assert.match(panelHtml, /<summary class="code-trace-summary">/);
  assert.match(panelHtml, /第 4 行/);
  assert.match(panelHtml, /看本步代码上下文/);
  assert.match(panelHtml, /class="trace-line is-current"/);
  assert.match(panelHtml, /aria-current="step"/);
  assert.doesNotMatch(panelHtml, /<script>/);
  assert.match(panelHtml, /&lt;script&gt;/);

  const promptHtml = renderStepPrompt('猜一猜 <RSS> 会涨吗？', '看右侧两列');
  assert.match(promptHtml, /本步先猜一猜/);
  assert.match(promptHtml, /&lt;RSS&gt;/);
  assert.equal(renderStepPrompt(''), '');

  const takeawayHtml = renderStepTakeaway('两段匿名映射已合并为同一 <VMA>', '点下一步看 free 后的命运');
  assert.match(takeawayHtml, /本步结论/);
  assert.match(takeawayHtml, /&lt;VMA&gt;/);
  assert.match(takeawayHtml, /点下一步看 free 后的命运/);
  assert.equal(renderStepTakeaway(''), '');

  const seqBrief = renderOriginalLabBrief('sequence');
  assert.match(seqBrief, /指导书第 10–11 页/);
  assert.match(seqBrief, /gcc -O0 -g malloc\.c/);

  const demandBrief = renderOriginalLabBrief('demand512');
  assert.match(demandBrief, /指导书第 11–12 页/);
  assert.match(demandBrief, /五次 ps/);

  const cowBrief = renderOriginalLabBrief('cow', { mib: 16, fraction: '1/4' });
  assert.match(cowBrief, /16 MiB/);
  assert.match(cowBrief, /1\/4/);

  const thpBrief = renderOriginalLabBrief('thp', { regionKib: 32768, strideKib: 2048, writes: 16 });
  assert.match(thpBrief, /thp_probe\.c/);
  assert.match(thpBrief, /32 MiB/);

  const badgesHtml = renderCowContextBadges(
    { role: 'child', phase: 'child_write', pagemap: { sampled_count: 8 } },
    { fraction: '1/4', written_pages: 1024 }
  );
  assert.match(badgesHtml, /子进程视角/);
  assert.match(badgesHtml, /fork 后 · 子进程改写 1\/4/);
  assert.match(badgesHtml, /固定抽样 8 页/);

  const zeroBadgesHtml = renderCowContextBadges(
    { role: 'parent', phase: 'child_write' },
    { fraction: '0', written_pages: 0 }
  );
  assert.match(zeroBadgesHtml, /父进程视角/);
  assert.match(zeroBadgesHtml, /零改写对照/);
  assert.match(zeroBadgesHtml, /目标匿名映射整段/);

  const syncHtml = renderActionSyncBanner(trace, '堆顶上涨且第 1 块驻留', true);
  assert.match(syncHtml, /class="action-sync-banner is-lit"/);
  assert.match(syncHtml, /正在执行（第 4 行）/);
  assert.match(syncHtml, /p1 = 0x55&lt;script&gt;/);
  assert.match(syncHtml, /堆顶上涨且第 1 块驻留/);
});
