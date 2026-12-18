import { $, state, esc, kib, table, stepNavigation, stepControls, sampleReadings, runTargetLabel, canCollect, sequenceBlocker, replayOriginLabel, environmentNote, api } from './ui.js';
import { buildCodeTrace, renderCodeTracePanel, renderActionSyncBanner, renderStepPrompt, renderStepTakeaway, renderOriginalLabBrief } from './code-trace.js';

const BLOCK_SIZES = ['1 KiB', '256 KiB', '1 MiB'];
const BLOCK_SIZE_KIB = [1, 256, 1024];
const PHASES = ['申请前', '申请 1 KiB', '申请 256 KiB', '申请 1 MiB', '全部释放'];
const C_CODE = [
  'void *p1, *p2, *p3;',
  'p1 = malloc(1 * 1024);',
  'p2 = malloc(256 * 1024);',
  'p3 = malloc(1024 * 1024);',
  'free(p1); free(p2); free(p3);'
];

function parseMmapCall(action) {
  for (const e of action?.events || []) {
    if (e.name !== 'mmap' || e.line !== action.source_line) continue;
    const m = /mmap\([^,]+,\s*(\d+),[^=]+=\s*0x([0-9a-fA-F]+)/.exec(e.text);
    if (!m) continue;
    const bytes = Number(m[1]);
    const start = BigInt('0x' + m[2]);
    const len = BigInt(bytes);
    const end = start + len;
    return {
      line: e.line,
      kernelChooses: /mmap\(NULL,/.test(e.text),
      privateAnonymousRW: /PROT_READ\|PROT_WRITE,\s*MAP_PRIVATE\|MAP_ANONYMOUS,/.test(e.text),
      bytes,
      sizeKib: Math.round(bytes / 1024),
      startHex: start.toString(16),
      lenHex: len.toString(16),
      endHex: end.toString(16)
    };
  }
  return null;
}

function groupBlocksIntoRegions(sample) {
  const map = new Map();
  (sample?.blocks || []).forEach((b, idx) => {
    (b.mappings || []).forEach(m => {
      const key = `${m.start}-${m.end}`;
      if (!map.has(key)) {
        map.set(key, {
          start: m.start,
          end: m.end,
          size_kib: m.size_kib,
          rss_kib: m.rss_kib,
          pathname: m.pathname,
          blocks: []
        });
      }
      const containsPointer = b.mapping?.start === m.start && b.mapping.end === m.end;
      map.get(key).blocks.push({ num: idx + 1, size: BLOCK_SIZES[idx], address: b.address, alive: b.alive, containsPointer });
    });
  });
  return [...map.values()];
}

export function sequenceRssEquation(sample, regions) {
  const total = kib(sample.related_rss_kib);
  return regions.length > 1 ? regions.map(region => kib(region.rss_kib)).join(' + ') + ' = ' + total : total;
}

function sharedPointerRegion(regions) {
  return regions.find(region => [2, 3].every(num =>
    region.blocks.some(block => block.num === num && block.containsPointer)));
}

const GOALS = [
  '哪些指针落在堆里？拿哪一行地址能证明？',
  '三个指针落在几段映射里？怎么判断两块是否共段？',
  '全部释放后，哪些旧地址还能在映射表里找到？'
];
const GUIDES = [
  '',
  '点 p1，看看哪一行的地址范围包含它（行末 [heap] 说明它在堆里）；要确认这次 malloc 有没有扩大堆，还要去下方看这一步的 brk 记录。',
  '点 p2，再点 p1。看程序拿到的这两个地址分别落在哪一行。',
  '轮流点 p2 和 p3。看图里哪个块亮了，再看下面高亮的映射行有没有换。',
  '三块都已释放。点一个旧地址，查查原来那一段现在还在不在。'
];

function guideText(data, phase) {
  if (phase !== 0) return GUIDES[phase];
  const baseline = data.samples[0]?.visual_regions || [];
  if (!baseline.length) {
    return '此时程序还没有分配 p1、p2、p3。下面的图按本次实验涉及的地址预留了位置，点下一步看第一块内存出现在哪里。';
  }
  const refs = baseline.filter(r => r.pathname !== '[heap]');
  if (refs.length === 1) {
    return `为了不干扰视线，下面只截取后面三块内存附近的位置。此时堆还没建，高地址旁有一段程序启动时已有的 ${kib(refs[0].size_kib)} 匿名映射作参照。`;
  }
  if (refs.length > 1) {
    const total = refs.reduce((sum, r) => sum + (r.size_kib || 0), 0);
    return `为了不干扰视线，下面只截取后面三块内存附近的位置。此时堆还没建，附近已有 ${refs.length} 段程序启动时建好的匿名映射（合计 ${kib(total)}）作参照。`;
  }
  return '为了不干扰视线，下面只截取后面三块内存附近的位置。此时还没有申请 p1、p2、p3。';
}

const hex = value => BigInt('0x' + value);
const contains = (r, address) => hex(r.start) <= hex(address) && hex(address) < hex(r.end);
const regionName = r => r.pathname === '[heap]' ? '堆 [heap]' : r.pathname || '匿名映射';
const range = r => `${r.start}–${r.end}`;
const ptr = address => '0x' + address;

function mapSlots(data) {
  const slots = data.allocations.map((address, i) => ({ address, number: i + 1 }));
  const baseline = data.samples[0].visual_regions || [];
  for (const r of baseline) {
    if (!slots.some(slot => contains(r, slot.address)))
      slots.push({ address: r.start, original: r });
  }
  // A block can span two VMAs. Give any remaining visible range its own place.
  for (const sample of data.samples) {
    for (const r of sample.visual_regions || []) {
      if (!slots.some(slot => contains(r, slot.address))) slots.push({ address: r.start });
    }
  }
  return slots.sort((a, b) => hex(a.address) < hex(b.address) ? -1 : 1);
}

function mappingDiagram(data, phase, join) {
  const sample = data.samples[phase];
  const regions = sample.visual_regions || groupBlocksIntoRegions(sample);
  const slots = mapSlots(data);
  const frames = regions.map(r => {
    const inside = slots.filter(s => contains(r, s.address));
    if (!inside.length) return '';
    const first = slots.indexOf(inside[0]);
    const labels = inside.map((slot, i) => {
      const b = sample.blocks[slot.number - 1];
      const pos = `style="grid-column:${i + 1}"`;
      if (b) return `<button type="button" class="addr-chip ${b.alive ? '' : 'released'} ${join?.high === slot.number ? 'seam' : ''}" ${pos} data-pointer="p${slot.number}" aria-pressed="false"><b>p${slot.number}</b><small>${b.alive ? BLOCK_SIZES[slot.number - 1] : '已释放'}</small></button>`;
      if (slot.original) return `<span class="addr-neighbor" ${pos}>原有区间<small>${kib(slot.original.size_kib)}</small></span>`;
      return '';
    }).join('');
    return `<div class="addr-vma ${r.pathname === '[heap]' ? 'heap' : 'anon'}" style="grid-column:${first + 1} / span ${inside.length}" data-range="${esc(range(r))}">
      <strong>${esc(regionName(r))}<small>${kib(r.size_kib)}</small></strong>${labels}
      <span class="addr-rss">RSS ${kib(r.rss_kib)}</span></div>`;
  }).join('');
  const gaps = [];
  for (let i = 0; i < slots.length; i++) {
    if (regions.some(r => contains(r, slots[i].address))) continue;
    const first = i;
    while (i+1 < slots.length && !regions.some(r => contains(r, slots[i+1].address))) i++;
    const label = !sample.visual_regions ? '未显示映射' : phase === 4 ? '旧地址处已无映射' : '此处尚无映射';
    const old = phase === 4 ? slots.slice(first, i+1).filter(s => s.number).map(s => 'p'+s.number).join(' ') : '';
    gaps.push(`<span class="addr-empty" data-old-pointers="${old}" style="grid-column:${first+1} / span ${i-first+1}">${label}</span>`);
  }
  return `<figure class="address-diagram"><figcaption><strong>指针在地址空间的什么位置？</strong><span>低地址 → 高地址</span></figcaption>
    <div class="addr-grid" style="--slots:${slots.length}">${frames}${gaps.join('')}</div>
    ${join ? `<p class="addr-boundary"><i class="seam-swatch" aria-hidden="true"></i>橙线标出两次 mmap 的共同边界 <code>${ptr(join.seam)}</code>（即使选中右侧块，橙线仍保持可见）。</p>` : ''}
    <p>外框 = maps 映射行（顶部虚拟大小，底部真实占用 RSS），按地址由左向右排列（宽度不按比例）。</p></figure>`;
}

function joinEvidence(data) {
  const second = parseMmapCall(data.actions[1]), third = parseMmapCall(data.actions[2]);
  const [p2, p3] = data.samples[3].blocks.slice(1);
  if (!p2.mapping || !p3.mapping || range(p2.mapping) !== range(p3.mapping) ||
      !second?.privateAnonymousRW || !third?.privateAnonymousRW) return null;
  if (third.endHex === second.startHex) return { low: 3, high: 2, seam: second.startHex, second, third };
  if (second.endHex === third.startHex) return { low: 2, high: 3, seam: third.startHex, second, third };
  return null;
}

function heapChange(data, phase) {
  const current = data.samples[phase].program_break;
  if (phase === 0) return `申请前的堆顶是 ${ptr(current)}。堆顶是堆在高地址一侧的边界。`;
  const previous = data.samples[phase - 1].program_break;
  const bytes = hex(current) - hex(previous);
  return bytes === 0n ? `堆顶仍在 ${ptr(current)}，这一阶段没有移动。`
    : `堆顶从 ${ptr(previous)} 移到 ${ptr(current)}，${bytes > 0n ? '升高' : '降低'}了 ${kib(Math.abs(Number(bytes)) / 1024)}。`;
}

function allocationNote(action) {
  return ({
    new_brk_range: '本步捕获到 brk 扩堆调用',
    extended_heap: 'brk 扩堆，块的开头在原堆里，尾部落在新空间',
    new_mmap_range: '本步捕获到新的匿名 mmap 调用',
    no_memory_syscall: '本步未触发新的 brk/mmap 调用（复用已有映射空间）'
  })[action.allocation_source] || '请结合本步的指针和系统调用核对来源';
}

function releaseResult(data) {
  const before = data.samples[3], after = data.samples[4];
  const calls = data.actions[3].events.filter(e => e.success);
  const unmapped = calls.filter(e => e.name === 'munmap').length;
  const shrank = calls.some(e => e.name === 'brk') && hex(after.program_break) < hex(before.program_break);
  const changes = [];
  if (shrank) changes.push('brk 使堆顶回缩');
  if (unmapped) changes.push(`成功调用 ${unmapped} 次 munmap`);
  const kept = [], gone = [];
  after.blocks.forEach((b, i) => (b.mapping ? kept : gone).push(`p${i + 1}`));
  const observation = [
    kept.length && `${kept.join('、')} 的旧地址仍在映射中`,
    gone.length && `${gone.join('、')} 的旧地址已无映射`
  ].filter(Boolean).join('，');
  return {method: changes.join('，'), observation};
}
function explanation(data, phase, join) {
  const sample = data.samples[phase];
  if (phase === 0) return 'Linux 按地址范围（VMA）记录进程可访问的每一段内存。打开 maps，每行开头的两个十六进制数就是这段的起点和终点。接下来用 malloc 返回的指针去核对它落在哪一行。';
  if (phase === 4) {
    const {method, observation} = releaseResult(data);
    return `free 把三个块还给分配器，之后不能再读写这些地址。${method ? `这一步${method}。` : ''}再查映射表，${observation}。`;
  }
  if (join && phase === 3) return `第二次和第三次 malloc 各拿到一个独立的块。两次 mmap 返回的都是可读写的私有匿名区间（rw-p），p${join.low} 对应的映射终点正好接上 p${join.high} 对应的映射起点，中间没有空隙。再看申请后的 smaps，两根指针落在同一行，说明 Linux 把相邻且属性一致的匿名区域合并成了一段映射。`;
  const action = data.actions[phase - 1];
  const source = action.allocation_source;
  let mmapNote = '分配器用 mmap 向 Linux 单独要一片匿名内存，再把可用部分的指针交还给程序。';
  if (source === 'new_mmap_range') {
    const mmapCall = parseMmapCall(action);
    const block = sample.blocks[phase - 1];
    if (mmapCall && block?.address) {
      const offset = hex(block.address) - hex(mmapCall.startHex);
      if (offset > 0n) {
        mmapNote = `分配器用 mmap 向 Linux 单独要一片页对齐的匿名内存（起点 ${ptr(mmapCall.startHex)}），在开头留出 ${offset} 字节（0x${offset.toString(16)}）作块管理头后，把后面的地址 ${ptr(block.address)} 交还给程序。`;
      } else if (offset === 0n) {
        mmapNote = `分配器用 mmap 向 Linux 单独要一片匿名内存，这次返回的指针（${ptr(block.address)}）正好就是这段映射的起点。`;
      }
    }
  }
  let brkNote = '分配器用 brk 抬高堆顶，再从这片 [heap] 空间里切出程序要求的大小。';
  if (source === 'new_brk_range' || source === 'extended_heap') {
    const brkCall = action.events.find(e => e.line === action.source_line);
    const prevBrk = data.samples[phase - 1]?.program_break;
    const currBrk = sample.program_break;
    const callText = brkCall ? `（L${brkCall.line}：${brkCall.text.replace(/\s+/g, ' ').trim()}）` : '';
    const moveText = prevBrk && currBrk && prevBrk !== currBrk ? `从 ${ptr(prevBrk)} 升到 ${ptr(currBrk)}` : '升高';
    brkNote = `本步的 brk 调用${callText}使堆顶${moveText}。点下方「找 brk、mmap 和 munmap」可以核对原文。`;
  }
  return ({
    new_brk_range: brkNote,
    extended_heap: '这次申请先用上了堆里剩余的空间，还不够，分配器又扩大了堆。' + brkNote,
    new_mmap_range: mmapNote,
    no_memory_syscall: '这一步没有新的内存管理系统调用，分配器直接使用了已有的空间。'
  })[source] || '用返回指针能查出它所在的区间。现有系统调用记录没有指明分配器取得这块空间的方式。';
}

function pointerReadout(sample) {
  if (!sample.blocks.length) return '';
  const pointers = sample.blocks.map((block, i) => {
    const m = block.mapping;
    const note = m ? `${ptr(m.start)} ≤ ${ptr(block.address)} < ${ptr(m.end)}。${block.alive ? '指针落在高亮的这一行。' : '块已释放，这个旧地址仍有映射。'}`
      : `p${i+1} 的旧地址 ${ptr(block.address)} 已经没有对应的映射行。`;
    return `<button type="button" data-pointer="p${i+1}" data-mapping="${esc(m?.start || '')}" data-note="${esc(note)}" aria-pressed="false">
      <code>p${i+1} = ${esc(ptr(block.address))}</code></button>`;
  });
  return `<div class="pointer-values" role="group" aria-label="选择要定位的指针">${pointers.join('')}</div>`;
}

function mappingLines(sample) {
  if (!sample.blocks.length) return '';
  const mappings = new Map();
  for (const b of sample.blocks) if (b.mapping) mappings.set(b.mapping.start, b.mapping);
  const rows = [...mappings.values()].sort((a,b) => hex(a.start) < hex(b.start) ? -1 : 1);
  return `<div class="pointer-maps"><strong>对应的 maps 行</strong> <small>取自本步 smaps 快照的区间首行</small>
    ${rows.map(m => `<code data-map-line="${esc(m.start)}">${esc(m.header.trimEnd())}</code>`).join('')}
    <p class="pointer-note" role="status">点指针，看它的地址落在哪一行。</p></div>`;
}

export function locateSequencePointer(button) {
  const panel = button.closest('#sequence-result');
  const name = button.dataset.pointer;
  const output = panel.querySelector(`.pointer-values [data-pointer="${name}"]`);
  const start = output.dataset.mapping;
  panel.querySelectorAll('[data-pointer]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.pointer === name)));
  panel.querySelectorAll('[data-map-line]').forEach(el => el.classList.toggle('located', el.dataset.mapLine === start));
  panel.querySelectorAll('.addr-vma').forEach(frame => frame.classList.toggle('located', !!frame.querySelector('[aria-pressed="true"]')));
  panel.querySelectorAll('[data-old-pointers]').forEach(gap => gap.classList.toggle('located', gap.dataset.oldPointers.split(' ').includes(name)));
  panel.querySelector('.pointer-note').textContent = output.dataset.note;
}

function exerciseRegions(sample) {
  if (sample?.phase !== 'alloc_1MiB' || sample.blocks.length !== 3 ||
      sample.blocks.some(block => !block.mapping)) return [];
  const regions = groupBlocksIntoRegions(sample);
  if (regions.some(region => !Number.isSafeInteger(region.rss_kib))) return [];
  return regions.sort((a, b) => BigInt('0x' + a.start) < BigInt('0x' + b.start) ? -1 : 1);
}

function renderRssExercise(sample, regions) {
  const label = index => '映射 ' + (index + 1);
  const options = regions.map((_, i) => `<option value="${i}">${label(i)}</option>`).join('');
  return `<details class="secondary-fold rss-exercise-fold"><summary>动手自测：自己算一遍三块内存的去重 RSS</summary>
    <div class="rss-exercise" aria-labelledby="rss-exercise-title">
      <p id="rss-exercise-title">用「起始地址 ≤ 指针 &lt; 结束地址」判断三个返回指针的归属，再将与三个块相交的各段映射 RSS 各加一次。</p>
      ${table(['映射', 'smaps 地址区间', '整段 RSS'], regions.map((r, i) =>
        [label(i), r.start + '–' + r.end, kib(r.rss_kib)]))}
      <form class="rss-exercise-form">
        <div class="rss-inputs">${sample.blocks.map((block, i) => `<label>块 ${i + 1} · <code>0x${esc(block.address)}</code>
          <select name="block-${i}" required><option value="">请选择映射</option>${options}</select></label>`).join('')}
        <label>去重后的 RSS（KiB）<input name="rss" type="number" min="0" step="1" required></label></div>
        <button type="submit" class="primary">核对我的答案</button>
        <div class="rss-feedback" aria-live="polite"></div>
      </form>
    </div>
  </details>`;
}

function attachRssExercise(sample, regions) {
  const form = $('.rss-exercise-form');
  if (!form) return;
  const expected = sample.blocks.map(block =>
    regions.findIndex(region => region.start === block.mapping?.start && region.end === block.mapping?.end));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const answers = new FormData(form);
    const entered = Number(answers.get('rss'));
    const wrong = expected.flatMap((index, i) => Number(answers.get('block-' + i)) === index ? [] : [i + 1]);
    const total = regions.reduce((sum, region) => sum + region.rss_kib, 0);
    const groups = regions.filter(region => region.blocks.length > 1);
    const repeated = regions.reduce((sum, region) => sum + region.rss_kib * region.blocks.length, 0);
    const duplicate = entered !== total && entered === repeated && groups.length;
    const correct = !wrong.length && entered === total;
    const matches = expected.map((index, i) => `块 ${i + 1} → 映射 ${index + 1}`).join('，');
    const equation = regions.map(region => region.rss_kib).join(' + ') + ' = ' + total + ' KiB';
    const feedback = correct ? '全部正确。' : [
      wrong.length ? '需重新核对块 ' + wrong.join('、') + ' 的指针归属。' : '三个指针的归属都正确。',
      entered !== total ? 'RSS 合计需重新核对。' : 'RSS 合计正确。',
      duplicate ? groups.map(region => '块 ' + region.blocks.map(block => block.num).join('、') +
        ' 与同一段映射相交，该段 ' + kib(region.rss_kib) + ' 只加一次。').join('') : ''
    ].join('');
    form.querySelector('.rss-feedback').textContent = feedback + ' ' + matches + '。RSS 合计 ' + equation + '。';
  });
}

const STEP_PROMPTS = [
  ['还没调任何 malloc 前，进程的堆顶停在哪里？', '点开下方深色 C 源码条确认起点，先记下堆顶地址，方便后面对照堆有没有变化。'],
  ['只申请 1 KiB 内存，返回指针会落在 [heap] 还是独立匿名映射？', '点下方指针 p1 看它落进哪一行，再结合系统调用原文核对是否触发了 brk。'],
  ['接着申请 256 KiB，分配器会继续用堆，还是改调 mmap？', '先看 p2 落在哪段，再看这一步的系统调用和堆顶变化。'],
  ['申请 1 MiB 后，p2 和 p3 在同一段映射里吗？', '分别点 p2 和 p3，再按不同的映射段计算 RSS。'],
  ['三块全部 free 以后，它们对应的映射区间会一起消失吗？', '用旧地址查映射表，再看系统调用和堆顶有没有变化。'],
  ['重新运行一次，三个指针地址会随 ASLR 变化——怎样核对新结果的归属与 RSS？', '对照下方基于本轮实测整理的三条结论，再按“起点 ≤ 指针 < 终点”核对新记录。']
];

function sequenceStepTakeaway(data, phase, join, sample, related) {
  if (phase === 0) {
    return renderStepTakeaway(
      `申请前堆顶位于 ${ptr(sample.program_break)}，已保存初始映射作为后续对照起点。`,
      '下一步先猜：申请 1 KiB 后，指针会落在堆里吗？'
    );
  }
  if (phase === 1 || phase === 2) {
    const action = data.actions?.[phase - 1];
    const block = sample.blocks?.[phase - 1];
    const target = block?.mapping ? regionName(block.mapping) : '未查到覆盖映射';
    const srcText = allocationNote(action);
    const nextHook = phase === 1
      ? '下一步先猜：申请 256 KiB 时，分配器会继续使用堆吗？'
      : '下一步先猜：加上第三次申请，三个块会落在几段映射里？';
    return renderStepTakeaway(
      `本轮 p${phase}（${BLOCK_SIZES[phase - 1]}）落在${target}，${srcText}；当前相关映射去重 RSS 为 ${sequenceRssEquation(sample, related)}。`,
      nextHook
    );
  }
  if (phase === 3) {
    const mergeText = join
      ? `两次相邻且属性一致的匿名 mmap 合并进了同一段映射（边界 ${ptr(join.seam)}），`
      : '';
    return renderStepTakeaway(
      `${mergeText}本轮 3 个块共涉及 ${sample.related_vma_count} 段映射，按映射去重后合计 RSS 为 ${sequenceRssEquation(sample, related)}。`,
      '下一步先猜：三块都释放后，哪些映射会从进程里消失？'
    );
  }
  if (phase === 4) {
    const {method, observation} = releaseResult(data);
    return renderStepTakeaway(
      `${method ? method + '。' : ''}${observation}。`,
      '下一步先想：怎样用这些映射算出三块内存的驻留量？'
    );
  }
  const peak = data?.samples?.[3];
  const peakRegions = peak ? groupBlocksIntoRegions(peak) : [];
  const summary = peak
    ? `每次运行的地址和映射分组都可能变化。本轮第三次申请后的 RSS 为 ${sequenceRssEquation(peak, peakRegions)}。换一轮记录，仍然按映射段去重。`
    : '重新运行地址会变化，请以当次实测的指针、系统调用和 smaps 为准。';
  return renderStepTakeaway(summary, '点下方按钮进入 3.3 按需调页，观察申请 512 MiB 后物理页何时真正分配。');
}

function sequenceStepReadings(data, phase, sample, related, join) {
  if (!sample) return [];
  const prev = phase > 0 ? data.samples?.[phase - 1] : null;
  const prevRelated = prev ? groupBlocksIntoRegions(prev) : [];
  const requestedKib = (sample.blocks || []).reduce((sum, b, idx) => sum + (b.alive ? (BLOCK_SIZE_KIB[idx] || 0) : 0), 0);
  const prevReqKib = prev ? (prev.blocks || []).reduce((sum, b, idx) => sum + (b.alive ? (BLOCK_SIZE_KIB[idx] || 0) : 0), 0) : 0;
  const reqDiff = phase > 0 ? requestedKib - prevReqKib : 0;

  const hasVirtual = !related.length || related.every(r => Number.isFinite(r.size_kib));
  const virtualKib = hasVirtual ? related.reduce((sum, r) => sum + (r.size_kib || 0), 0) : null;
  const prevHasVirtual = prev && (!prevRelated.length || prevRelated.every(r => Number.isFinite(r.size_kib)));
  const prevVirtualKib = prevHasVirtual ? prevRelated.reduce((sum, r) => sum + (r.size_kib || 0), 0) : null;
  const virtualDiff = virtualKib !== null && prevVirtualKib !== null ? virtualKib - prevVirtualKib : null;

  const rssKib = Number.isFinite(sample.related_rss_kib) ? sample.related_rss_kib : null;
  const prevRssKib = Number.isFinite(prev?.related_rss_kib) ? prev.related_rss_kib : null;
  const rssDiff = rssKib !== null && prevRssKib !== null ? rssKib - prevRssKib : null;

  const vmaCount = Number.isFinite(sample.related_vma_count) ? sample.related_vma_count : related.length;
  const prevVmaCount = prev ? (Number.isFinite(prev.related_vma_count) ? prev.related_vma_count : prevRelated.length) : null;
  const vmaDiff = prevVmaCount !== null ? vmaCount - prevVmaCount : null;

  let virtualDelta = phase === 0 ? '尚未调用 malloc' : (virtualKib === null ? '本步映射大小未记录' : '与上步相同');
  if (virtualDiff !== null) {
    if (phase === 4) {
      virtualDelta = virtualDiff === 0 ? '与释放前相同'
        : `较上步 ${virtualDiff < 0 ? '−' : '+'}${kib(Math.abs(virtualDiff))} ${virtualDiff < 0 ? '↓' : '↑'}`;
    } else if (virtualDiff > 0) {
      virtualDelta = join ? `较上步 +${kib(virtualDiff)} ↑（与上一段合并）` : `较上步 +${kib(virtualDiff)} ↑`;
    } else if (virtualDiff < 0) {
      virtualDelta = `较上步 −${kib(Math.abs(virtualDiff))} ↓`;
    }
  }

  let rssDelta = phase === 0 ? '基线对照起点' : (rssKib === null ? '本步 RSS 未采到' : '与上步相同');
  if (rssDiff !== null && rssDiff !== 0) {
    rssDelta = `较上步 ${rssDiff > 0 ? '+' : '−'}${kib(Math.abs(rssDiff))} ${rssDiff > 0 ? '↑' : '↓'}`;
  }

  let vmaDelta = phase === 0 ? '未建目标映射' : '段数未增';
  if (join) {
    vmaDelta = `虽新调 mmap，因相邻合并段数未增（共 ${vmaCount} 段）`;
  } else if (vmaDiff > 0) {
    vmaDelta = `较上步 +${vmaDiff} 段 ↑（新涉及的映射）`;
  } else if (vmaDiff < 0) {
    vmaDelta = `较上步 −${Math.abs(vmaDiff)} 段 ↓`;
  } else if (phase > 0 && data.actions?.[phase - 1]?.allocation_source === 'no_memory_syscall') {
    vmaDelta = '复用已有映射';
  }

  return [
    [
      '累计申请块大小',
      phase === 0 ? '0 KiB' : kib(requestedKib),
      {
        primary: true,
        explain: '程序向 malloc 要了多少',
        delta: phase === 0 ? '还没开始申请' : (reqDiff > 0 ? `较上步 +${kib(reqDiff)} ↑` : reqDiff < 0 ? `较上步 −${kib(Math.abs(reqDiff))} ↓（已全部 free）` : '与上步相同'),
        tone: reqDiff > 0 ? 'up' : reqDiff < 0 ? 'down' : 'flat',
        changed: reqDiff !== 0
      }
    ],
    [
      '相关映射虚拟大小',
      virtualKib === null ? '—' : kib(virtualKib),
      {
        primary: true,
        explain: 'Linux 登记了多大虚拟区间',
        delta: virtualDelta,
        tone: virtualDiff > 0 ? 'up' : virtualDiff < 0 ? 'down' : 'flat',
        changed: Boolean(virtualDiff)
      }
    ],
    [
      '相关映射 RSS（去重）',
      rssKib === null ? '—' : kib(rssKib),
      {
        primary: true,
        explain: '实际用了多少物理内存',
        delta: rssDelta,
        tone: rssDiff > 0 ? 'up' : rssDiff < 0 ? 'down' : 'flat',
        changed: Boolean(rssDiff)
      }
    ],
    [
      '涉及映射段数',
      `${vmaCount} 段`,
      {
        delta: vmaDelta,
        tone: vmaDiff > 0 ? 'up' : vmaDiff < 0 ? 'down' : 'flat',
        changed: Boolean(vmaDiff) || Boolean(join)
      }
    ]
  ];
}

function renderObservation(c, phase, exerciseHtml = '', codePanel = '', syncBanner = '') {
  const data = c.data, sample = data.samples[phase];
  const action = phase ? data.actions[phase - 1] : null;
  const join = phase === 3 ? joinEvidence(data) : null;
  const related = groupBlocksIntoRegions(sample);
  const starts = (sample.visual_regions || related).slice().sort((a,b) => Number(a.pathname === '[heap]') - Number(b.pathname === '[heap]')).map(r => r.start);
  const raw = `<div class="raw-links"><button data-raw="${esc(c.id)}" data-kind="smaps" data-phase="${esc(sample.phase)}" data-vma-starts="${esc(starts.join(','))}" data-step-label="${esc(PHASES[phase])}">找本步映射和 RSS（smaps）</button>
    <button data-raw="${esc(c.id)}" data-kind="syscalls" ${action ? `data-line-start="${esc(action.begin_line)}" data-line-end="${esc(action.end_line)}"` : ''} data-step-label="${esc(PHASES[phase])}">找 brk、mmap 和 munmap</button>
    ${join ? `<button data-compare-merge="${esc(c.id)}">对照第三次申请前后</button>` : ''}</div>`;
  const current = sample.blocks[phase - 1];
  const previousArea = join && data.samples[2].blocks[1].mapping;
  const sizeChange = previousArea && current.mapping.size_kib === previousArea.size_kib + join.third.sizeKib
    ? `<p>第③步时，p2 所在的映射已有 ${kib(previousArea.size_kib)}。申请 p3 时，mmap 又映射了 ${kib(join.third.sizeKib)}，现在整段是 ${kib(current.mapping.size_kib)}。这是地址范围，驻留量另看 RSS。</p>` : '';
  const evidence = join ? `<div class="mmap-evidence"><p>p2 对应的 mmap　<code>${range({start:ptr(join.second.startHex),end:ptr(join.second.endHex)})}</code></p>
    <p>p3 对应的 mmap　<code>${range({start:ptr(join.third.startHex),end:ptr(join.third.endHex)})}</code></p>
    <p>共同边界是 <code>${ptr(join.seam)}</code>。这个地址属于较高的区间。首尾相接的是两次 mmap 的范围，p2 和 p3 各自仍有自己的起点和长度。</p>${sizeChange}</div>` : '';
  const formulaBar = phase > 0 && phase < 4 && related.length ? `<div class="rss-formula-bar" aria-label="按映射段去重算式">
    <span class="formula-label">${join ? '去重算式（p2、p3 共用同一段，绝不算两遍）' : '按映射段统计 RSS'}</span>
    <div class="ledger-formula">${related.map(r => {
      const holders = r.blocks.map(b => 'p' + b.num).join('、');
      return `<span class="ledger-pill ${r.pathname === '[heap]' ? 'is-heap' : 'is-mmap'}"><small>${esc(regionName(r))}（${holders}）</small><strong>${kib(r.rss_kib)}</strong></span>`;
    }).join('<span class="ledger-op">+</span>')}<span class="ledger-op">=</span><span class="ledger-total">${kib(sample.related_rss_kib)}</span></div>
  </div>` : '';
  return `<section class="seq-panel" id="sequence-result" aria-labelledby="sequence-heading">
    <div class="demand-heading"><div class="phase-heading"><h2 id="sequence-heading">${PHASES[phase]}</h2><code>${esc(C_CODE[phase])}</code></div></div>
    ${renderStepPrompt(...(STEP_PROMPTS[phase] || []))}
    ${syncBanner}
    ${codePanel}
    ${sampleReadings(sequenceStepReadings(data, phase, sample, related, join))}
    <p class="phase-note">${esc(guideText(data, phase))}</p>
    ${pointerReadout(sample)}${mappingDiagram(data, phase, join)}${mappingLines(sample)}
    <p class="map-total">程序手中还有 <strong>${sample.count} 块</strong>。${phase === 0 ? '从下一步起，用返回指针找它所在的外框。' : `${phase === 4 ? '按旧地址范围查到' : '这些块共涉及'} <strong>${sample.related_vma_count} 段映射</strong>${phase === 4 ? `（合计 RSS ${kib(sample.related_rss_kib)}）` : ''}。`}</p>${formulaBar}
    <details class="secondary-fold"><summary>${join ? '为什么两个块落在同一段？' : 'Linux 怎么处理这一步？'}</summary>
      <p>${esc(explanation(data, phase, join))}</p><p>${esc(heapChange(data, phase))}</p>
      ${join?.third.kernelChooses ? `<p>为什么 p3 在 p2 ${join.low === 3 ? '前面' : '后面'}？申请 p3 时，分配器传给 mmap 的第一个参数是 NULL，请内核挑一块足够大的空地址范围。这一次内核选中了 p2 的${join.low === 3 ? '低' : '高'}地址一侧。再运行一次，可以用两个 mmap 的返回地址检查位置。</p>` : ''}</details>
    <details class="secondary-fold"><summary>${join ? '看 p2、p3 所在的映射行与系统调用记录' : '核对本步 smaps 映射行与系统调用记录'}</summary>
      <p class="raw-guide">可点下方「找本步映射和 RSS」与「找 brk、mmap 和 munmap」对照原文${join ? '，或点「对照第三次申请前后」看区间合并' : ''}。</p>
      ${evidence}${phase ? `<p>按涉及的映射逐段相加，合计 RSS 为 <strong>${esc(sequenceRssEquation(sample, related))}</strong>。</p>` : '<p>采集程序额外保留了这份申请前快照，供后面几步对照。</p>'}${raw}</details>
    ${exerciseHtml}
    ${sequenceStepTakeaway(data, phase, join, sample, related)}
    ${stepControls(phase, 6)}</section>`;
}

function reproduction() {
  return `<details class="secondary-fold sequence-practice"><summary>在自己的 openEuler 上做一遍</summary>
    <p>开两个终端。A 运行课内程序，B 观察同一个进程。A 每停一次，先在 B 保存一份映射，再回 A 按一次回车。</p>
    <h3>终端 A · 启动课内程序</h3><p>从课程代码包的根目录运行下面三行。看到 PID 和 p1 后，把程序停在这里。</p>
    <pre><code>cd lab3/lab3_2
gcc -O0 -g malloc.c -o malloc
./malloc</code></pre>
    <h3>终端 B · 记下四次暂停</h3><p>在自己的实验记录目录运行第一行，输入 A 打印的 PID。表中每条命令都等 A 停到对应位置再执行。</p>
    <pre><code>read -rp '输入终端 A 打印的 PID：' pid</code></pre>
    ${table(['A 停在哪里','在 B 执行'],[
      ['已打印 p1','cat "/proc/$pid/maps" > p1.maps'],
      ['按一次回车，打印 p2','cat "/proc/$pid/maps" > p2.maps'],
      ['再按一次，打印 p3','cat "/proc/$pid/maps" > p3.maps'],
      ['再按一次，三个 free 已执行，没有新提示','cat "/proc/$pid/maps" > freed.maps']
    ])}
    <p>想算 RSS，在 p3 暂停时一并运行 <code>cat "/proc/$pid/smaps" &gt; p3.smaps</code>。保存 freed.maps 后，回到 A 再按一次回车结束。课内原程序第一次停在 p1 打印之后，网页第①步的申请前照片是采集程序额外记的。</p>
    <h3>用你自己的三个地址交代结果</h3>
    <ol><li>用 <code>cat p3.maps</code> 看映射表。每行开头是十六进制的起点和终点。对 p1、p2、p3 各写一行 <strong>起点 ≤ 指针 &lt; 终点</strong>；末列写着 <code>[heap]</code> 的就是堆。</li>
    <li>比对三个区间的起点和终点。两个端点都相同，就在同一段。选做：从 p3.smaps 找到这几段的 Rss，每段只加一次。</li>
    <li>用 <code>cat freed.maps</code> 再查这三个旧地址，写下谁仍有映射。即使原来的长区间变短，也要用旧地址逐个判断。</li></ol>
    <p>每次运行都用这一次的指针和映射表。原程序先打印 PID，此时分配器可能已经建好了堆。</p></details>`;
}

function comparisonReadings(data) {
  const samples = data.samples, peak = samples[3], freed = samples[4];
  const rows = samples.map((s, i) => [PHASES[i], ptr(s.program_break), s.count, s.related_vma_count, kib(s.related_rss_kib)]);
  const groups = peak.blocks.map((b,i) => `p${i+1}：${b.mapping ? regionName(b.mapping) + ' ' + range(b.mapping) : '没有覆盖指针的映射'}`);
  const retained = freed.blocks.map((b,i) => `p${i+1} ${b.mapping ? '仍有映射' : '已无映射'}`).join('，');
  return `${table(['采样时刻','堆顶地址','存活块','相关映射','整段 RSS'],rows)}
      <p>在第三次申请后的快照中，分别用「起点 ≤ 指针 &lt; 终点」定位：</p>
      <ul>${groups.map((g,i) => `<li><code>${esc(ptr(peak.blocks[i].address))}</code> → ${esc(g)}</li>`).join('')}</ul>
      <p>这 ${peak.count} 个块涉及 ${peak.related_vma_count} 段映射，整段 RSS 合计 ${kib(peak.related_rss_kib)}。释放后，${esc(retained)}。</p>`;
}

// Bind the prediction to verified data from the same three allocation sizes.
export function addressSnapshot(report, c) {
  if (report?.data_origin !== 'real_execution' || report.integrity?.status !== 'verified'
      || c?.suite !== 'sequence' || c.integrity !== 'verified' || c.status !== 'completed'
      || c.validation?.status !== 'passed' || !report.cases.includes(c)) return null;
  const peak = c.data?.samples?.[3], addresses = c.data?.allocations;
  if (peak?.phase !== 'alloc_1MiB' || peak.blocks?.length !== 3 || addresses?.length !== 3) return null;
  const hex = value => typeof value === 'string' && /^[0-9a-f]+$/i.test(value);
  const regions = [];
  for (const [i, block] of peak.blocks.entries()) {
    const m = block.mapping;
    if (block.requested_bytes !== BLOCK_SIZE_KIB[i] * 1024 || block.address !== addresses[i]
        || ![m?.start, m?.end, block.address].every(hex)) return null;
    const [lo, hi, p] = [m.start, m.end, block.address].map(n => BigInt('0x' + n));
    if (p < lo || p >= hi) return null;
    regions.push(lo.toString(16) + '–' + hi.toString(16));
  }
  return {addresses, regions, shared: regions[1] === regions[2]};
}

export async function historicalTrial(current, c, runs, guess, read) {
  const first = addressSnapshot(current, c);
  if (!first) throw Error('当前记录不足以核对三个指针。');
  for (const item of runs) {
    if (item.group !== 'example' || item.status !== 'completed' || item.environment_issue
        || !item.suites?.includes('sequence') || item.run_id === current.run_id) continue;
    let report;
    try { report = await read(item.id); } catch { continue; }
    if (report?.run_id !== item.run_id || report.status !== 'completed' || !Array.isArray(report.cases)) continue;
    const cases = report.cases.filter(row => row.suite === 'sequence');
    for (const [index, sample] of cases.entries()) {
      const other = addressSnapshot(report, sample);
      if (!other) continue;
      const changed = other.addresses.filter((a, i) => BigInt('0x' + a) !== BigInt('0x' + first.addresses[i])).length;
      const link = '/#' + new URLSearchParams({run:item.id, topic:'sequence', case:index, step:3});
      return '<p><strong>' + (guess === other.shared ? '预测与实测一致' : '再看一次区间边界') +
        '</strong> · 历史实测对比，本次没有启动新进程。</p>' +
        table(['指针','当前地址','另一轮地址','另一轮所在区间（十六进制）'],
          other.addresses.map((address,i) => ['p' + (i + 1), ptr(first.addresses[i]), ptr(address), other.regions[i]])) +
        '<p>三个指针中有 ' + changed + ' 个地址发生变化。p2 和 p3 在当前记录中' +
        (first.shared ? '共段' : '分属两段') + '，在另一轮中' + (other.shared ? '共段' : '分属两段') +
        '。判断依据是同一轮的映射起止地址，不能只看指针数值有没有变化。</p>' +
        esc(environmentNote(current.environment, report.environment)) +
        '<br><small>当前 ' + esc(current.run_id) + ' / ' + esc(c.id) + ' · 对照 ' + esc(item.run_id) + ' / ' + esc(sample.id) +
        '</small><p><a class="nav-link" href="' + link + '">到对照记录第④步，点 p2 和 p3 核对映射 →</a></p>';
    }
  }
  throw Error('没有找到另一份通过核验的 3.2 实测。请检查随包 examples 是否完整。');
}

function historyQuestion(c) {
  if (!addressSnapshot(state.report, c)) return '';
  return `<section class="address-trial history-trial">
    <h3>换一次运行，p2 和 p3 会落在同一段映射吗？</h3>
    <p>先预测，再查看另一份历史实测。对照两行区间，检查起点 ≤ 指针 &lt; 终点。</p>
    <div class="practice-action"><button data-guess-region="same">我猜在同一段</button>
      <button data-guess-region="apart">我猜在不同段</button></div>
    <div role="status"></div></section>`;
}

function bindHistory(c) {
  const panel = $('.history-trial');
  if (!panel) return;
  const output = panel.querySelector('[role=status]');
  const buttons = panel.querySelectorAll('[data-guess-region]');
  for (const button of buttons) button.addEventListener('click', async () => {
    buttons.forEach(b => { b.disabled = true; });
    output.textContent = '正在核验对照记录…';
    try {
      output.innerHTML = await historicalTrial(state.report, c, state.runs, button.dataset.guessRegion === 'same',
        id => api('/api/report?id=' + encodeURIComponent(id)));
      panel.querySelector('.practice-action').textContent = '你的预测：' + button.textContent;
    } catch (err) {
      output.textContent = err.message;
      buttons.forEach(b => { b.disabled = false; });
    }
  });
}

function addressTrial(c) {
  const reason = sequenceBlocker(state.config);
  if (reason) return '<p class="detail-copy">' + esc(reason) + ' 历史记录仍可核对。</p>';
  const trial = state.sequenceTrial;
  const current = trial?.run === state.id && trial.caseId === c.id ? trial : null;
  const before = state.report.data_origin === 'real_execution' && c.integrity === 'verified' ? c.data?.allocations : null;
  let result = '';
  if (current?.addresses) {
    const after = current.addresses;
    const addressRows = after.map((address, i) => before
      ? ['p' + (i + 1), ptr(before[i]), ptr(address)]
      : ['p' + (i + 1), ptr(address)]);
    const columns = before ? ['指针', '上一次', '刚跑的一次'] : ['指针', '刚跑的一次'];
    result = table(columns, addressRows) +
      `<a class="nav-link" href="/#${new URLSearchParams({ run: current.newId, topic: 'sequence', step: 3 })}">用新地址查看第④步的映射 →</a>`;
  }
  const label = current?.running ? '正在运行…' : before ? '再跑一次，比较地址' : '重新运行一次';
  return `<div class="address-trial"><div class="practice-action"><button id="run-sequence" class="ghost-action">${label}</button><span class="practice-hint">将在${esc(runTargetLabel())}实跑 1 个新进程（约数秒），并在下方列出对比新指针</span></div>
    <div role="status">${current?.error ? `<p>${esc(current.error)} ${current.newId ? `<a href="/#${new URLSearchParams({run: current.newId, topic: 'evidence'})}">查看这次的记录</a>` : ''}</p>` : result}</div></div>`;
}

function conclusionTakeaways(data) {
  if (!data?.samples?.[3] || !data?.samples?.[4]) return '';
  const peak = data.samples[3];
  const inHeap = peak.blocks.flatMap((b, i) => b.mapping?.pathname === '[heap]' ? [`p${i + 1}`] : []);
  const byRange = new Map();
  peak.blocks.forEach((b, i) => {
    if (!b.mapping) return;
    const key = range(b.mapping);
    byRange.set(key, [...(byRange.get(key) || []), `p${i + 1}`]);
  });
  const shared = [...byRange.values()].filter(list => list.length > 1);
  const related = groupBlocksIntoRegions(peak);
  const {method, observation} = releaseResult(data);
  const brkSteps = peak.blocks.flatMap((b, i) => {
    if (b.mapping?.pathname !== '[heap]') return [];
    const act = data.actions?.[i];
    if (!['new_brk_range', 'extended_heap'].includes(act?.allocation_source)) return [];
    const ev = act.events.find(e => e.line === act.source_line);
    return [ev ? `p${i + 1} 对应第 ${i + 2} 步 <code>L${ev.line} ${esc(ev.text.replace(/\s+/g, ' ').trim())}</code>` : `p${i + 1}（第 ${i + 2} 步）有新增 brk`];
  });
  const heapDesc = inHeap.length
    ? `${inHeap.join('、')} 落在标有 <code>[heap]</code> 的行。${brkSteps.length ? `扩堆记录见 ${brkSteps.join('，')}` : '本轮没有确认这些块触发了扩堆'}`
    : '本轮未观测到落在 <code>[heap]</code> 的块';
  return `<div class="conclusion-summary"><h3>本次实测的三条核心结论</h3><ol>
    <li><strong>谁落在堆里、是否扩堆：</strong>${heapDesc}。</li>
    <li><strong>几段映射与去重 RSS：</strong>3 个块共涉及 <strong>${peak.related_vma_count} 段映射</strong>${shared.length ? `（${shared.map(g => g.join('、')).join('；')} 对应同一行映射）` : ''}；按映射段只加一次，合计物理驻留为 <strong>${esc(sequenceRssEquation(peak, related))}</strong>。</li>
    <li><strong>全部释放之后：</strong>${esc(method ? method + '。' : '')}${esc(observation)}。</li>
  </ol></div>`;
}

function renderComparison(c, readings, codePanel = '') {
  return `<section class="seq-panel seq-comparison" id="sequence-result" aria-labelledby="sequence-heading">
    <div class="demand-heading"><h2 id="sequence-heading">整理结论</h2></div>
    ${renderStepPrompt(...(STEP_PROMPTS[5] || []))}
    ${codePanel}
    ${conclusionTakeaways(c.data)}
    ${addressTrial(c)}
    ${historyQuestion(c)}
    <details class="secondary-fold"><summary>对照示例的五步完整数据表</summary>${readings}</details>
    ${reproduction()}
    <p class="detail-copy">想换另一份历史记录检验判断？<a class="nav-link" href="/#${new URLSearchParams({ run: state.id, topic: 'evidence' })}">去原始证据查看或切换记录 →</a></p>
    ${sequenceStepTakeaway(c.data, 5, null, null, [])}
    ${stepControls(5, 6, '<a class="btn-link primary" href="/labs/3.3?replay=demand512">继续 3.3 · 第一次写入 →</a>')}</section>`;
}

function unavailableReading(c, cases) {
  const failed = c.integrity === 'failed';
  const smaps = c.artifacts?.smaps;
  const reason = failed && smaps && c.error?.message?.includes(smaps)
    ? '这次实验的映射记录（smaps）未通过校验'
    : failed ? '这次实验的记录未通过校验' : '这次采集没有留下完整的实测记录';
  const other = cases.findIndex(item => item !== c && item.integrity === 'verified' && item.data?.samples?.length);
  const switchCase = other < 0 ? '' : `<button data-select-case="${other}">看第 ${esc(cases[other].parameters.repeat)} 次实测</button>`;
  const target = state.phase === 5 ? '五步结果' : '这一步的实测结果';
  return `<p class="integrity-warning">${reason}，无法显示${target}。</p>
    ${switchCase}<p><a class="nav-link" href="/#${new URLSearchParams({run: state.id, topic: 'evidence'})}">去原始证据查看原因</a></p>`;
}

export function renderSequence() {
  const cases = state.report.cases.filter(c => c.suite === 'sequence');
  const content = $('#content');
  if (!cases.length) {
    content.innerHTML = '<h2>连续三次 malloc</h2><p>这份记录没有 3.2 的采样。' +
      (canCollect(state.config) ? '可在顶部更换记录，或从侧栏重新采集本项实验。' : '可在顶部更换记录。') +
      '</p><a href="/labs/3.2">打开 3.2 实验</a> · <a href="/#topic=evidence">浏览原始证据</a>';
    return;
  }
  state.selected = Math.min(state.selected, cases.length - 1);
  const c = cases[state.selected], data = c.data;
  const titles = [...PHASES, '整理结论'];
  state.phase = Math.min(Math.max(0, state.phase), titles.length - 1);
  let step;
  const sample = state.phase < 5 ? data?.samples?.[state.phase] : null;
  const regions = c.validation?.status === 'passed' ? exerciseRegions(sample) : [];
  const exerciseHtml = regions.length ? renderRssExercise(sample, regions) : '';
  const trace = buildCodeTrace('sequence', state.phase, { allocations: data?.allocations });
  const codePanel = renderCodeTracePanel(trace);
  let seqSyncWatch = '记录初始堆顶位置作为对比基线';
  if (sample && state.phase === 4) {
    const {method, observation} = releaseResult(data);
    seqSyncWatch = method || observation;
  } else if (sample && state.phase > 0) {
    seqSyncWatch = state.phase === 3 && joinEvidence(data)
      ? '两次 mmap 首尾相接，合并后的映射只计一次 RSS'
      : allocationNote(data.actions[state.phase - 1]);
  }
  const syncBanner = renderActionSyncBanner(trace, seqSyncWatch, state.phase > 0 && state.phase < 5);
  if (state.phase === 5 && !data) {
    step = `<section class="seq-panel" id="sequence-result"><h2>整理结论</h2>
      ${unavailableReading(c, cases)}${stepControls(5, 6)}</section>`;
  } else if (state.phase === 5) {
    step = renderComparison(c, comparisonReadings(data), codePanel);
  } else if (data) {
    step = renderObservation(c, state.phase, exerciseHtml, codePanel, syncBanner);
  } else {
    step = `<section class="seq-panel" id="sequence-result" aria-labelledby="sequence-heading">
      <div class="phase-heading"><h2 id="sequence-heading">${PHASES[state.phase]}</h2><code>${esc(C_CODE[state.phase])}</code></div>
      ${codePanel}${unavailableReading(c, cases)}${stepControls(state.phase, 6)}</section>`;
  }
  content.innerHTML = `<section class="malloc-lesson seq-reading sequence-tutorial">
    <header class="focus-intro"><small class="question-kicker">实验 3.2 · 虚拟地址与映射合并 · ${replayOriginLabel(state.report)}</small>
      <h1>连续三次 malloc，内存去了哪里？</h1>
      <p>依次申请 1 KiB、256 KiB 和 1 MiB，再全部释放。点一个指针，看它落在 maps 的哪一行，再查系统调用，找出这块内存的来历。</p>
      ${renderOriginalLabBrief('sequence')}
      ${state.phase === 0 ? `<h2>实验目标</h2><ol class="sequence-questions">${GOALS.map(q => `<li>${q}</li>`).join('')}</ol>` : ''}</header>
    ${stepNavigation(titles, state.phase)}
    ${step}
    </section>`;
  if (regions.length) attachRssExercise(sample, regions);
  if (state.phase === 5 && data) bindHistory(c);
}
export { parseMmapCall, groupBlocksIntoRegions, sharedPointerRegion };
