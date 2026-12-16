import { $, state, labels, esc, kib, table, api, download, canCollect, demandCollectionMode, runTargetLabel, diagnosisHTML, findingFor, evidenceButtons, loadOriginalPs, stepNavigation, stepControls, sampleReadings, lessonPractice, missingReading, demandPair, url, replayOriginLabel } from './ui.js';
import { newestReplay, viewCases, demandEnvironmentReplays, demandProcessCandidates } from './curriculum.js';
import { demandPracticeEvidence, practiceAttemptSchema } from './practice-data.js';
import { demandPairTimeline, demandMetricData, demandRepeatReadings, demandRepeatMetric, demandMeasurement, demandExerciseReadings, gradeDemandExercise } from './comparison-data.js';
import { formatHex, demandPageTrace, renderDemandPagemapPanel } from './pagemap-view.js';
import { buildCodeTrace, renderCodeTracePanel, renderOriginalLabBrief } from './code-trace.js';

const lab31Return = '<a class="nav-link replay-return" href="/labs/3.1">← 返回 3.1 实验任务</a>';

function lab31Navigation(current) {
  const pages = [
    { suite: 'layout', topic: 'layout', title: '程序地址分布' },
    { suite: 'link-dynamic', topic: 'group3', title: '动态链接映射' },
    { suite: 'link-static', topic: 'group3', title: '静态链接映射' }
  ];
  const position = pages.findIndex(page => page.suite === current.suite);
  if (position < 0) return '';
  const link = (page, next) => {
    if (!page) return '';
    const index = viewCases(state.report.cases, page.topic, item => item.suite).findIndex(item =>
      item.suite === page.suite && item.parameters.repeat === current.parameters.repeat);
    const href = page.href || (index >= 0
      ? '/#' + new URLSearchParams({ run: state.id, topic: page.topic, case: index })
      : newestReplay('3.1', page.topic, page.suite, state.id)?.href);
    if (!href) return '';
    return `<a class="replay-nav-item${next ? ' is-next' : ''}" href="${esc(href)}">
      <span class="replay-nav-caption">${next ? '接着看' : '上一项'}</span>
      <span class="replay-nav-title">${next ? '' : '← '}${esc(page.title)}${next ? ' →' : ''}</span>
    </a>`;
  };
  return `<nav class="replay-navigation" aria-label="3.1 回放导览">
    ${link(pages[position - 1], false)}
    ${link(pages[position + 1] || { title: '3.2 连续三次 malloc', href: '/labs/3.2?replay=sequence' }, true)}
  </nav>`;
}

function renderLayout() {
  const intro = `<div class="course-intro">
    ${lab31Return}
    <small class="question-kicker">实验 3.1 · 虚拟地址与映射</small>
    <h2>程序里的地址都在哪里？</h2>
    <p>对照《第七章 主存管理》课件第 9、12、43–49 页，先想一想：程序的函数代码和栈上的局部变量能放在同一块可写内存里吗？只读常量应该是什么权限？</p>
    ${canCollect(state.config) ? `<div class="sequence-controls">
      <button id="run-layout" class="primary">重新采集地址空间实验</button>
      <span class="picker-hint">会运行 3 次独立进程并保存各自的地址、装载段和 smaps</span>
    </div>` : ''}
  </div>`;
  const cases = state.report.cases.filter(c => c.suite === 'layout');
  if (!cases.length) {
    $('#content').innerHTML = intro + '<p class="empty">这份记录里没有「程序地址」实验。可在顶部切换到包含该实验的记录。</p>';
    return;
  }
  state.selected = Math.min(state.selected, cases.length - 1);
  const c = cases[state.selected], d = c.data;
  const short = name => name ? name.split('/').at(-1) : '匿名映射';
  const selector = `<label class="selector"><span>换一次实验：</span><select id="case-select">${cases.map((item, i) => `<option value="${i}" ${i === state.selected ? 'selected' : ''}>第 ${item.parameters.repeat} 次实验 · ${esc(labels[item.status] || item.status)}</option>`).join('')}</select></label>`;

  const addressStack = d ? `<div class="addr-stack-card">
    <div class="addr-stack-head">
      <span class="section-label">虚拟地址空间分布（由高地址到低地址）</span>
      <div class="semantic-legend" aria-label="映射颜色语义">
        <span class="legend-item"><i class="swatch swatch-heap"></i>堆区 [heap]</span>
        <span class="legend-item"><i class="swatch swatch-mmap"></i>匿名映射</span>
      </div>
    </div>
    <div class="addr-stack">
      ${[...d.samples].sort((a, b) => BigInt('0x' + b.address) > BigInt('0x' + a.address) ? 1 : -1).map(s => {
        const perm = s.permissions.slice(0, 3);
        const permClass = perm.includes('x') ? 'perm-exec' : perm.includes('w') ? 'perm-write' : 'perm-ro';
        const regionClass = s.pathname === '[heap]' ? 'slot-heap' : !s.pathname ? 'slot-anon' : '';
        return `<div class="addr-slot ${regionClass}">
          <span class="perm-badge ${permClass}">${esc(s.permissions)}</span>
          <div class="addr-slot-main">
            <strong>${esc(s.symbol_label)}</strong>
            <small>${esc(short(s.pathname))}${s.elf_object ? ` · ${esc(short(s.elf_object))} #${s.elf_segment_index}` : ''}</small>
          </div>
          <code>0x${esc(s.address)}</code>
        </div>`;
      }).join('')}
    </div>
  </div>` : '';

  const points = d
    ? table(['程序对象', '虚拟地址', '权限', '所在映射', '对应 ELF 段'], d.samples.map(s => [s.symbol_label, '0x' + s.address, s.permissions, short(s.pathname), s.elf_object ? short(s.elf_object) + ' · #' + s.elf_segment_index : '堆 / 栈（运行时分配）']))
    : '<p class="empty">本次采集没有拿到完整结果，点下方按钮可查看原始记录。</p>';
  const segments = d
    ? table(['程序 / 库 · 段号', '装载基址', 'ELF 段虚拟地址', '运行起点', 'ELF 权限', '跨映射数'], d.segments.map(s => [short(s.object) + ' · #' + s.index, '0x' + s.load_bias, '0x' + s.vaddr, '0x' + s.start, s.flags, s.mappings.length]))
    : '';
  const repeats = cases.filter(item => item.data).map(item => [`第 ${item.parameters.repeat} 次`, ...['function', 'stack'].map(symbol => '0x' + item.data.samples.find(s => s.symbol === symbol).address)]);
  const findings = findingFor([c.id], ['address_mapping', 'layout_permissions', 'incomplete_evidence']);

  $('#content').innerHTML = intro + `<div class="experiment lab31-replay"><div class="observation">
    ${selector}
    <p class="muted">当前进程 PID ${esc(d?.condition.pid ?? '未知')} · ${c.validation.status === 'passed' ? '权限检查通过' : '权限与常见默认值不同'}</p>
    ${addressStack}
    <details class="secondary-fold"><summary>展开 7 类对象的完整对照表</summary>
      ${points}
      <div class="explanation-box"><span class="explain-tag">怎么看权限和地址</span><p>权限里 r=可读、w=可写、x=可执行，p 表示私有映射（写时复制）。表格展示的是虚拟地址；映射区间和权限告诉你能在哪里读写；有多少页已驻留，要看 RSS。</p></div>
    </details>
    <details class="secondary-fold"><summary>进一步看：程序和动态库是怎么装进地址空间的？</summary>
      <p class="detail-copy">装入后的段起点 = 装载基址 + ELF 段虚拟地址。一个 ELF 装载段（PT_LOAD）有时会横跨多条映射，装载器还可能收紧部分页面的写权限。</p>
      ${segments}
      ${d ? `<details><summary>展开各段相交的映射原文</summary><pre>${esc(d.segments.map(s => short(s.object) + ' #' + s.index + '\n' + s.mappings.join('\n')).join('\n\n'))}</pre></details>` : ''}
    </details>
    <details class="secondary-fold"><summary>${repeats.length > 1 ? `对比 ${repeats.length} 次实验的地址` : "查看这次实验的函数与栈地址"}</summary>
      ${table(['实验轮次', '函数地址', '栈变量地址'], repeats)}
      <p class="detail-copy">${repeats.length > 1 ? "逐行比较：函数和栈的地址有哪些变化？结合编译方式和地址随机化解释。" : "当前只有一份完整的地址记录。重新采集后，可比较不同进程的地址。"}</p>
    </details>
    <p class="course-question">想一想：知道了某个变量的虚拟地址和所属映射，能直接算出它占用的物理页框号吗？</p>
    ${c.error ? `<pre>${esc(JSON.stringify(c.error, null, 2))}</pre>` : ''}
    ${c.artifacts ? `<div class="raw-links">${evidenceButtons(c)}</div>` : ''}
  </div>${diagnosisHTML(findings)}</div>${lab31Navigation(c)}`;
}

const courseSteps = [
  { title: '申请之前', code: '尚未调用 malloc', question: '程序即将拿到的地址，和内存条上的物理位置是一回事吗？', theory: 'C 程序拿到的是虚拟地址。操作系统通过页表把虚拟页映射到物理页；这一步先把“申请前”的映射存下来做基准对照。' },
  { title: '申请完成，尚未写入', code: 'memory = malloc(size)', question: '申请了这么大空间，物理内存占用（RSS）会立刻涨这么多吗？', theory: 'malloc 返回了可用的虚拟地址，但操作系统此时大多只登记了映射范围。小块申请时，分配器写管理信息会先触碰第 1 页，所以有时能看到 4 KiB 的初始驻留。' },
  { title: '写入前四分之一', code: '每隔一页写 1 字节，累计写到 1/4', question: '往刚申请的内存里第一次写数据，RSS 和缺页数会怎么变？', theory: '首次写入尚未建立物理页映射的匿名虚拟页时，会触发次缺页异常（不读磁盘），内核趁此时分配一块清零的物理页框并建立页表映射。如果是 1 KiB 小块，因为所在页之前已经驻留，这里的缺页可以是 0。' },
  { title: '写到一半', code: '继续按页写入，累计写到 1/2', question: '接着往后面的新页写，RSS 和缺页是不是同步增长？', theory: '对照上一步看：这里“本步次缺页”记录这一步新发生的缺页增量，“相关映射 RSS”记录采样时的总物理驻留。' },
  { title: '写完全部目标位置', code: '按步长写入剩余位置', question: '为什么测到的“相关映射 RSS”有时比申请的字节数还大？', theory: '因为 malloc 块可能和其他管理信息或对象共处同一段 VMA，RSS 统计的是整段映射的物理占用；而即使每页只写 1 字节，内核也是整页整页分配物理内存。' },
  { title: '释放之后', code: 'free(memory)', question: '调用 free 之后，原来那段映射一定会立刻从 smaps 里消失吗？', theory: 'free 只是把内存交还给用户态分配器。大块（mmap 分配）通常会立刻 munmap 归还内核；小块（brk 堆区）往往被分配器留在进程里给下次复用。记住释放后的指针千万不要再读写。' }
];

function worksheetHref(c, sample, pageIndex = null) {
  const query = new URLSearchParams({run: state.id, case: c.id});
  if (sample?.phase) query.set('phase', sample.phase);
  if (pageIndex !== null) query.set('page', pageIndex);
  if (new URLSearchParams(globalThis.location?.search || '').get('verification') === '1') query.set('verification', '1');
  return `/lesson?${query}#case-observation`;
}

function renderCourse() {
  const cases = state.report.cases.filter(c => c.suite === 'course').sort((a,b) => b.parameters.requested_kib - a.parameters.requested_kib || a.parameters.repeat - b.parameters.repeat);
  if (!cases.length) { $('#content').innerHTML = missingReading(); return; }
  state.selected = Math.min(state.selected, cases.length - 1);
  state.phase = Math.min(Math.max(0,state.phase), courseSteps.length - 1);
  const c = cases[state.selected], step = courseSteps[state.phase], sample = c.data?.samples[state.phase];
  const stride = c.data?.condition?.step_pages;
  const action = stride && state.phase >= 2 && state.phase <= 4
    ? '每 ' + stride + ' 页写 1 字节，累计完成 ' + ['¼','½','全部'][state.phase-2] + ' 目标位置'
    : step.code;
  const sizes = new Map();
  for (const [i, item] of cases.entries()) {
    const size = item.parameters.requested_kib;
    if (!sizes.has(size) || item === c) sizes.set(size, i);
  }
  const notes = worksheetHref(c, sample);
  const noteLink = `<a class="btn-link" href="${esc(notes)}">引用本步写笔记 →</a>`;
  const last = state.phase === courseSteps.length - 1;
  $('#content').innerHTML = `<section class="seq-reading focused-lesson"><header class="focus-intro"><small class="question-kicker">3.3 · 大小块对照</small><h1>申请多大，会怎样影响首次写入？</h1></header>
    <div class="lesson-conditions">${[...sizes].map(([size,i]) => `<button data-condition="${i}" aria-pressed="${i === state.selected}">${kib(size)}</button>`).join('')}</div>
    ${stepNavigation(courseSteps.map(s=>s.title), state.phase, 'data-course-step')}
    <section class="seq-panel" id="sequence-result"><h2>${esc(step.title)}</h2><p><code>${esc(action)}</code></p><p>${esc(step.question)}</p>
    ${sample ? sampleReadings([['累计写入位置',sample.written_positions],['目标映射 RSS',sample.mapping_present ? kib(sample.rss_kib) : '无目标映射'],['本步次缺页',sample.action_minor]]) : missingReading()}
    <p>${esc(step.theory)}</p><details class="secondary-fold"><summary>查看这一步的原文</summary><div class="raw-links">${evidenceButtons(c,{phase:sample?.phase,stepLabel:step.title},['jsonl','smaps'])}</div></details>
    ${sample && !last ? `<p>${noteLink}</p>` : ''}${stepControls(state.phase, courseSteps.length, sample ? noteLink : '')}</section></section>`;
}

const demandActions = {
  before_alloc: ['申请前', '还没申请，为什么已经占了内存？', '先记下整个进程的驻留量（RSS）。', '程序启动时，代码、栈和运行库就已经用到了一些物理页。'],
  allocated: ['申请内存', '申请 512 MiB，就用掉了 512 MiB 吗？', '调用 malloc，拿到指针后先不写。', 'Linux 先建立虚拟映射，实际驻留的部分看 RSS。'],
  write_quarter: ['写到 ¼', '写完 A 段，RSS 涨了多少？', '写入前 128 MiB。', '写到还未驻留的页时，内核通过缺页处理分配物理页。'],
  write_half: ['写到 ½', '接着写 B 段，哪些页发生了变化？', '从 128 MiB 处继续写 B，写到 256 MiB。', '若一张大页覆盖多个位置，写到下一个位置前，它就可能已经驻留。'],
  write_all: ['全部写完', '写完 C 段，整段内存都驻留了吗？', '从 256 MiB 处继续写 C，直到 512 MiB 末尾。', '对照同一段映射的大小和 RSS，就能看出多少内存已经驻留。'],
  freed: ['释放后', '释放后，原地址还有映射吗？', '核对写入的内容，再调用 free。', '分配器可以保留映射，也可以把它还给内核。释放后不能再读写旧指针。']
};

function demandRelease(sample) {
  if (sample?.mapping_present === true) return '旧地址处映射仍保留，RSS 统计整段映射。';
  if (sample?.mapping_present === false) return '本轮 smaps 中旧地址已无映射，RSS 无读数。';
  return '未记录释放后的映射状态。';
}

function demandSteps(c) {
  const controlled = Boolean(c.parameters.thp_advice);
  return (c.data?.samples || []).map(sample => {
    let [title, question, program, kernel] = demandActions[sample.phase] || [sample.phase, '本步采到了什么？', '读取本步采样。', '对照原始记录。'];
    const stride = c.data.condition?.stride;
    if (sample.phase === 'write_quarter' && Number.isSafeInteger(stride) && stride > 0) {
      program = `每隔 ${kib(stride / 1024)} 写一个 A，写到 128 MiB。`;
    }
    if (controlled && sample.phase === 'before_alloc') {
      question = '还没建立映射，进程已占用多少内存？';
    } else if (controlled && sample.phase === 'allocated') {
      program = '用 mmap 预留空间，取出对齐的 512 MiB，再设置大页建议。';
      kernel = '建议只影响分配策略。是否真的用了大页，要看匿名大页读数。';
    } else if (controlled && sample.phase === 'freed') {
      program = '核对写入的内容，再用 munmap 释放整个保留区。';
      kernel = '映射撤销后，smaps 中就查不到这一段的 RSS 了。';
    } else if (controlled && sample.phase.startsWith('write_')) {
      const segment = {write_quarter: 'A', write_half: 'B', write_all: 'C'}[sample.phase];
      question = `写完 ${segment} 段，两组次缺页差多少？`;
      kernel = c.data.condition?.process_thp_disabled === 1
        ? '进程已禁用透明大页。对照两行，看看映射上的建议能否改变结果。'
        : '一张大页能覆盖多个写入位置，所以相同的写入量可能触发更少的缺页。';
    }
    return {title, question, program, kernel, sample};
  });
}

function stackSteps(c) {
  const data = c.data;
  if (!data?.samples?.length) return [];
  const [first, ...recursive] = data.samples;
  const limit = kib(data.condition.limit_kib);
  const steps = [{
    title: '递归前', question: '栈上限就是实际占用吗？',
    program: `子进程把栈上限设为 ${limit}，准备递归 ${data.condition.target_depth} 层。`,
    kernel: 'Linux 按需分配栈页。比较上限、当前映射大小和驻留量（RSS）。', sample: first
  }];
  if (recursive.length) {
    const last = recursive.at(-1);
    steps.push({title: '递归增长', question: '递归越深，栈怎么变？',
      program: `每层都写入一个 ${kib(data.condition.frame_bytes / 1024)} 的局部数组。最后一次采样在第 ${last.count} 层。`,
      kernel: '之前的栈帧还在。访问新的栈页时，Linux 在上限内按需扩展栈。', sample: last});
  }
  if (data.outcome) {
    const {signal} = data.outcome;
    steps.push({title: '进程结束', question: '子进程怎样结束了？',
      program: `父进程用 wait4 读取退出状态。日志最后采到第 ${data.samples.at(-1).count} 层。`,
      kernel: signal === 11 ? `继续递归时，栈受 ${limit} 上限约束。访问越界触发了段错误，实际停止的层数可能更深。`
        : signal ? 'Linux 把终止信号报告给父进程。' : '这次递归正常返回，Linux 把退出码交给父进程。'});
  }
  return steps;
}

function demandEnvironmentNav(parameters) {
  const env = state.report.environment || {};
  const options = demandEnvironmentReplays(state.runs, state.id, parameters, state.phase);
  const distro = env.distribution?.PRETTY_NAME || env.system || '环境未记录';
  const contextName = name => ({
    'qemu-tcg': 'QEMU TCG', wsl2: 'WSL2', 'linux-local': '本地 Linux'
  })[name] || name;
  const pageInfo = [
    distro, contextName(env.execution_context), env.kernel,
    Number.isFinite(env.page_bytes) ? '基础页 ' + kib(env.page_bytes / 1024) : null,
    env.thp_enabled ? '系统 THP ' + env.thp_enabled : null
  ].filter(Boolean).join(' · ');
  const links = options.length > 1 ? `<nav class="demand-environments" aria-label="切换同轮实验环境">
    ${options.map(({ run, index, step, current }) => {
      const label = [run.distribution, contextName(run.execution_context)].filter(Boolean).join(' · ');
      if (current) return `<span aria-current="true">${esc(label)}</span>`;
      const hash = new URLSearchParams({ run: run.id, topic: 'group3', case: index, step });
      return `<a href="/${esc(location.search)}#${esc(hash)}" title="${esc(run.kernel)}">${esc(label)} →</a>`;
    }).join('')}
  </nav><p class="detail-copy">切换环境会保留当前轮次、策略组和采样步骤。两组的条件对照在各自环境内进行。</p>` : '';
  return `<div class="demand-environment"><p class="detail-copy">当前环境 · ${esc(pageInfo)}</p>${links}</div>`;
}

const demandChartMetrics = [
  ['rss_kib', '目标映射 RSS', kib],
  ['huge_kib', '匿名大页驻留量', kib],
  ['action_minor', '本步次缺页', value => value.toLocaleString('zh-CN') + ' 次']
];
const demandChartGroups = ['禁用大页建议', '使用大页建议'];
let demandTimelineView;

function demandChart(rows, activePhase, [metric, label, format], selected) {
  const { readings, maximum } = demandMetricData(rows, metric);
  const bar = (value, index) => {
    const width = value === null || maximum === 0 ? 0 : value / maximum * 100;
    const text = value === null ? (metric === 'action_minor' ? '未记录' : '—') : format(value);
    return `<div class="demand-bar" data-group="${index}">
      <span class="demand-bar-track" aria-hidden="true"><span style="width:${width}%"></span></span>
      <b><span class="demand-chart-group">${demandChartGroups[index]}：</span>${esc(text)}</b>
    </div>`;
  };
  const scale = maximum > 0 ? `统一量程 0 – ${format(maximum)}`
    : readings.some(row => row.values.includes(0)) ? '已有读数均为 0' : '暂无读数';
  return `<div class="demand-chart" data-metric="${metric}"${selected ? '' : ' hidden'}>
    <p class="demand-chart-scale">${esc(scale)}</p>
    <ol class="demand-chart-rows" aria-label="${label}分步对照">
      ${readings.map(({ phase, values }) => `<li${phase === activePhase ? ' aria-current="step"' : ''}>
        <strong>${esc(demandActions[phase]?.[0] || phase)}</strong>
        <div>${values.map(bar).join('')}</div>
      </li>`).join('')}
    </ol>
  </div>`;
}

function demandTimeline(c, pair, activePhase) {
  if (state.report.integrity?.status !== 'verified' || state.report.data_origin !== 'real_execution') return '';
  const rows = demandPairTimeline(pair);
  if (!rows.length) return '';
  const rss = sample => sample.mapping_present === false ? '无目标映射' : kib(demandMeasurement(sample, 'rss_kib'));
  const huge = sample => kib(demandMeasurement(sample, 'huge_kib'));
  const csvUrl = url('/api/export', { id: state.id, format: 'demand-pair-csv', case: c.id });
  const repeat = c.parameters.repeat;
  if (!demandTimelineView || demandTimelineView.run !== state.id || demandTimelineView.repeat !== repeat) {
    demandTimelineView = { run: state.id, repeat, metric: 'rss_kib', open: false };
  }
  const { metric, open } = demandTimelineView;
  return `<details class="secondary-fold demand-timeline"${open ? ' open' : ''}><summary>对照本轮六个阶段</summary>
    <div class="demand-chart-toolbar">
      <label>比较指标 <select id="demand-chart-metric">${demandChartMetrics.map(([key, label]) =>
        `<option value="${key}"${key === metric ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <ul class="demand-chart-legend" aria-label="策略组图例">${demandChartGroups.map((name, index) =>
        `<li data-group="${index}">${name}</li>`).join('')}</ul>
    </div>
    ${demandChartMetrics.map(spec => demandChart(rows, activePhase, spec, spec[0] === metric)).join('')}
    <p class="detail-copy">RSS 和匿名大页量来自目标映射。每步次缺页取自各自进程。映射尚未建立或已释放时，图中显示「—」，CSV 对应单元格留空。</p>
    <details class="secondary-fold"><summary>查看六阶段数据表</summary>
      ${table(['阶段', '禁用 RSS', '请求 RSS', '禁用大页量', '请求大页量', '禁用次缺页', '请求次缺页'],
        rows.map(({ phase, disabled, enabled }) => [demandActions[phase]?.[0] || phase, rss(disabled), rss(enabled),
          huge(disabled), huge(enabled), demandMeasurement(disabled, 'action_minor'), demandMeasurement(enabled, 'action_minor')]),
        rows.findIndex(row => row.phase === activePhase))}
    </details>
    <div class="raw-links"><a class="btn-link" href="${esc(csvUrl)}" download>下载本轮两组 CSV</a></div>
  </details>`;
}

function bindDemandTimeline() {
  const timeline = $('.demand-timeline');
  if (!timeline) return;
  const view = demandTimelineView;
  const select = timeline.querySelector('#demand-chart-metric');
  timeline.addEventListener('toggle', () => {
    if (timeline.isConnected) view.open = timeline.open;
  });
  select?.addEventListener('change', () => {
    view.metric = select.value;
    for (const chart of timeline.querySelectorAll('.demand-chart')) {
      chart.hidden = chart.dataset.metric !== view.metric;
    }
  });
}

function demandRepeatReview(rows, activePhase, parameters) {
  if (!rows.length) return '';
  const previous = $('#demand-repeat-review');
  const open = previous?.dataset.run === state.id && previous.open;
  const issues = {
    pair: '两组未唯一配对',
    validation: '案例未完成或未通过校验',
    condition: '两组进程级大页设置不同',
    phase: '阶段或写入量不一致'
  };
  const metrics = demandChartMetrics.map(([key, label, format]) => ({
    label, format, ...demandRepeatMetric(rows, key)
  }));
  const signed = (value, format) => (value > 0 ? '+' : value < 0 ? '−' : '') + format(Math.abs(value));
  const matched = rows.filter(row => !row.issue).length;
  return `<details class="secondary-fold demand-repeat-review" id="demand-repeat-review" data-run="${esc(state.id)}"${open ? ' open' : ''}>
    <summary>跨轮核对本步</summary>
    <p class="detail-copy"><strong>${esc(demandActions[activePhase]?.[0] || activePhase)} · ${matched}/${rows.length} 轮可配对</strong>。汇总当前记录中的同一阶段。配对差为使用大页建议组减去禁用组。</p>
    ${matched ? `<dl class="sample-readings demand-repeat-metrics">
      ${metrics.map(({ label, format, summary }) => `<div><dt>${label} · 差值中位数</dt>
        <dd>${summary ? signed(summary.median, format) : '—'}</dd>
        <small>${summary ? `范围 ${signed(summary.min, format)} 至 ${signed(summary.max, format)} · ${summary.count} 轮`
          : '没有两组均可用的读数'}</small></div>`).join('')}</dl>` : ''}
    <p class="detail-copy">每格按「禁用 / 使用」列出两组原始读数。「—」表示没有该指标的读数。</p>
    ${table(['轮次', ...metrics.map(({ label }) => label), '配对状态'], rows.map(({ repeat, issue }, index) => [
      `第 ${repeat} 轮`,
      ...metrics.map(({ values, format }) => issue ? '—' : values[index].map(value => value === null ? '—' : format(value)).join(' / ')),
      issue ? issues[issue] : '已配对'
    ]), rows.findIndex(row => row.repeat === parameters.repeat))}
    ${canCollect(state.config) ? `<button type="button" id="run-demand-thp" data-mode="${esc(demandCollectionMode(parameters))}">在${esc(runTargetLabel().trim())}按本组条件重跑三轮</button>` : ''}
  </details>`;
}

const demandPracticeSessions = new Map();

function demandEvidencePractice(practice) {
  if (!practice) return '';
  return `<form class="demand-evidence-exercise">
    <p class="detail-copy">在两组 <code>smaps</code> 查本步目标映射的 <code>Rss</code> 与 <code>AnonHugePages</code>。第三项查同阶段 JSONL 的 <code>action_minor</code>，并结合探针的 <code>getrusage</code> 采集口径判断。</p>
    <div class="demand-exercise-fields">
      <label>使用组的 RSS 相对禁用组<select name="rss" required>
        <option value="">请选择</option><option value="-1">更小</option><option value="0">相同</option><option value="1">更大</option>
      </select></label>
      <label>使用组的 AnonHugePages<select name="huge" required>
        <option value="">请选择</option><option value="present">有匿名大页驻留</option><option value="zero">实测为 0 KiB</option>
      </select></label>
      <label>本步次缺页采用的统计范围<select name="scope" required>
        <option value="">请选择</option><option value="mapping">目标 VMA</option><option value="process">各组各自的进程</option>
      </select></label>
    </div>
    <button class="primary" type="submit">核对三项判断</button>
    <div class="demand-exercise-feedback" role="status"></div>
    <div class="demand-first-attempt" hidden>
      <p class="detail-copy"></p>
      <button type="button">下载本步首次作答</button>
    </div>
  </form>`;
}

function bindDemandEvidencePractice(practice, selected, phase) {
  const form = $('.demand-evidence-exercise');
  if (!form || !practice) return;
  const report = state.report;
  const repeat = selected.parameters.repeat;
  const key = JSON.stringify([report.original_report_sha256, repeat, phase]);
  if (!demandPracticeSessions.has(key)) demandPracticeSessions.set(key, {});
  const session = demandPracticeSessions.get(key);
  const evidence = form.closest('.demand-evidence');
  const first = form.querySelector('.demand-first-attempt');
  const feedback = form.querySelector('.demand-exercise-feedback');
  const markOpened = () => {
    if (evidence.isConnected && evidence.open) session.openedAt ??= performance.now();
  };
  const showFirst = () => {
    if (!session.firstAttempt) return;
    const {score, total} = session.firstAttempt;
    first.querySelector('p').textContent = `本页首次作答 ${score} / ${total} 项。重答后仍可下载首答，刷新会清除这份记录。`;
    first.hidden = false;
  };
  evidence.addEventListener('toggle', markOpened);
  markOpened();
  showFirst();
  first.querySelector('button').addEventListener('click', () => {
    if (session.firstAttempt) download(session.firstAttempt, `vmobserve-3.3-${report.run_id}-r${repeat}-${phase}-first.json`);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(form);
    const answers = Object.fromEntries(['rss', 'huge', 'scope'].map(name => [name, data.get(name)]));
    const result = gradeDemandExercise(practice, answers);
    if (!result) return;
    if (!session.firstAttempt) {
      const pair = demandPair(report.cases, selected);
      session.firstAttempt = {
        schema_version: practiceAttemptSchema, kind: 'learner_self_check',
        submitted_at: new Date().toISOString(),
        elapsed_ms_since_evidence_opened: session.openedAt == null ? null : Math.round(performance.now() - session.openedAt),
        evidence: demandPracticeEvidence(report, pair, repeat, phase),
        ...result
      };
    }
    const hints = {
      rss: `禁用组 RSS ${kib(practice.disabledRss)}，使用组 RSS ${kib(practice.enabledRss)}。依据是两组目标 VMA 的 Rss。`,
      huge: `使用组 AnonHugePages 为 ${kib(practice.enabledHuge)}。实际驻留量由这一项读出，madvise 的返回值用于判断建议调用是否成功。`,
      scope: '次缺页取自各组进程本步的 getrusage 增量，统计范围覆盖整个进程。'
    };
    feedback.innerHTML = `<strong>本次答对 ${result.score} / ${result.total} 项</strong><ol>${result.responses.map(row =>
      `<li>${row.correct ? '正确' : '再核对'} · ${esc(hints[row.question])}</li>`).join('')}</ol>`;
    showFirst();
  });
}

function demandProcessPanel() {
  const previous = $('.demand-process-comparison');
  const open = previous?.dataset.run === state.id && previous.open;
  return `<details class="secondary-fold demand-process-comparison" data-run="${esc(state.id)}"${open ? ' open' : ''}>
    <summary>同阶段比较进程级开关</summary>
    <p class="detail-copy" role="status"></p>
    <div class="demand-process-results"></div>
  </details>`;
}

function demandProcessResults(evidence, downloadUrl) {
  const {phase, repeat, cases} = evidence;
  const href = row => {
    const hash = new URLSearchParams({run: row.record_id, topic: 'group3', case: row.case_index, step: row.step_index});
    return '/' + location.search + '#' + hash;
  };
  const read = (label, key, format = String) => [label, ...cases.map(row => row[key] === null ? '—' : format(row[key]))];
  return `<p class="detail-copy"><strong>${esc(demandActions[phase]?.[0] || phase)} · 第 ${esc(repeat)} 轮 · 两组均使用 MADV_HUGEPAGE</strong></p>
    ${table(['观测指标', '解除进程禁用', '进程级禁用'], [
      read('进程禁用读回', 'process_thp_disabled'),
      read('madvise 返回值', 'madvise_result'),
      read('累计写入位置', 'written_positions'),
      ...demandChartMetrics.map(([key, label, format]) => read(label, key, format))
    ])}
    <p class="detail-copy">两组目标 VMA 的 RSS 与匿名大页来自 smaps，次缺页为各自进程的本步增量。「—」表示该步没有对应读数。</p>
    <ul class="demand-process-sources">${cases.map(row =>
      `<li><a href="${esc(href(row))}">${row.process_thp === 'allow' ? '解除禁用原文' : '进程禁用原文'} · ${esc(row.run_id)}</a></li>`).join('')}</ul>
    <div class="raw-links"><a class="btn-link" href="${esc(downloadUrl)}" download>下载本步对照证据 JSON</a></div>`;
}

function bindDemandProcessPanel(parameters, phase) {
  const panel = $('.demand-process-comparison');
  if (!panel || !phase) return;
  const repeat = parameters.repeat;
  const id = state.id;
  const candidates = demandProcessCandidates(state.runs, id, parameters);
  const status = panel.querySelector('[role="status"]');
  const result = panel.querySelector('.demand-process-results');
  let started = false;
  const load = async () => {
    if (!panel.open || started) return;
    started = true;
    if (!candidates.length) {
      status.textContent = '当前目录没有同一环境和轮次的另一进程条件记录。';
      return;
    }
    status.textContent = '正在核对对应记录的探针、环境与采样阶段…';
    const issues = new Set();
    const endpoint = '/api/demand-process-comparison';
    for (const candidate of candidates) {
      const params = {id, other: candidate.id, repeat, phase};
      try {
        const evidence = await api(url(endpoint, params));
        if (!panel.isConnected) return;
        result.innerHTML = demandProcessResults(evidence, url(endpoint, {...params, download: 1}));
        status.textContent = '';
        return;
      } catch (error) {
        if (!panel.isConnected) return;
        issues.add(error instanceof TypeError ? '本地服务连接失败' : error.message);
      }
    }
    status.textContent = '无法并排核对，' + [...issues].join('、') + '。';
    started = false;
  };
  panel.addEventListener('toggle', load);
  if (panel.open) load();
}

function demandPolicyPanel(c, sample, rounds, practice, pair, matched) {
  const repeat = c.parameters.repeat;
  const available = pair.length ? pair : [c];
  const phase = sample?.phase || 'before_alloc';
  const readings = available.map(item => item.data?.samples.find(row => row.phase === phase));
  const policyName = item => item.parameters.thp_advice === 'off' ? '禁用大页建议' : '使用大页建议';
  const observed = demandMeasurement(matched?.enabled, 'huge_kib');
  const process = c.parameters.process_thp;
  const blocked = pair[1]?.data?.condition?.process_thp_disabled === 1 && pair[1]?.data?.policy?.result === 0;
  const interpretation = !pair.length ? '本轮缺组或存在重复策略案例，当前仅展示所选案例。'
    : !matched ? '本轮缺少通过校验的配对证据。可查看已有原文和各组状态。'
    : [matched.disabled, matched.enabled].some(s => typeof s.mapping_present !== 'boolean')
      ? '至少一组未记录映射状态，无法比较两组驻留量。'
    : !matched.disabled.mapping_present || !matched.enabled.mapping_present ? '本阶段至少一组缺少目标映射，驻留量无法配对。'
    : observed === null ? '建议大页组缺少有效的 AnonHugePages 读数，无法判断本步是否使用了匿名大页。'
    : observed > 0 ? '使用大页建议组本步采到了匿名大页。对照缺页增量时，注意它是进程级计数。'
    : blocked ? '映射建议调用成功，进程级禁用读回为 1。本步的 AnonHugePages 实测为 0 KiB。'
    : '使用大页建议组在本步的匿名大页驻留为 0 KiB。可继续查看后续写入阶段。';
  const counterexample = process ? null : newestReplay('3.3', 'group3', 'demand512-thp-disable');
  const processLink = counterexample ? `<p class="detail-copy"><a href="${esc(counterexample.href)}">查看进程级禁用时的四分之一写入反例</a></p>` : '';
  const baseline = newestReplay('3.3', 'group3', 'demand512');
  return `<details class="secondary-fold demand-policy">
    <summary>查看原始数据、练习与更多对照</summary>
    <p>第 ${esc(repeat)} 轮。两个进程按相同步长写入 512 MiB，分别设置禁用大页和建议使用大页。</p>
    ${demandEnvironmentNav(c.parameters)}
    ${process ? `<p class="detail-copy">本轮两组进程条件均为${process === 'disable' ? '「禁用透明大页」' : '「解除透明大页禁用」'}。</p>` : ''}
    ${processLink}
    <div class="demand-prediction"></div>
    <details class="secondary-fold demand-evidence"><summary>${practice ? '读原文，核对三项判断' : pair.length ? '查看本步两组原文' : '查看当前案例原文'}</summary>
    ${available.map((item, i) => `<div class="raw-links"><strong>${policyName(item)}</strong>
      ${evidenceButtons(item, { phase, stepLabel: demandActions[phase]?.[0] }, ['jsonl'])}
      ${evidenceButtons(item, { recordKind: 'policy', labels: {jsonl: '大页策略'} }, ['jsonl'])}
      ${evidenceButtons(item, { phase, vmaStart: readings[i]?.mapping_header?.split('-')[0] }, ['smaps', 'pagemap'])}</div>`).join('')}
    ${demandEvidencePractice(practice)}
    </details>
    <details class="secondary-fold demand-result"><summary>${pair.length ? '查看本步两组采样' : '查看当前案例采样'}</summary>
    ${table(['组别', 'madvise', ...(process ? ['进程禁用读回'] : []), 'VmFlags（大页标记）', '累计写入位置', '映射 RSS', 'AnonHugePages（大页占用）', '本步次缺页', '检查状态'], available.map((item, i) => {
      const row = readings[i];
      const policy = item?.data?.policy;
      return [policyName(item), !policy ? '未采集' : policy.result === 0 ? '成功' : '失败 · errno ' + policy.errno,
        ...(process ? [item.data?.condition?.process_thp_disabled] : []),
        row?.vm_flags?.filter(flag => flag === 'hg' || flag === 'nh').join(' ') || '—',
        demandMeasurement(row, 'count'), kib(demandMeasurement(row, 'rss_kib')), kib(demandMeasurement(row, 'huge_kib')),
        demandMeasurement(row, 'action_minor'), item.validation?.status === 'passed' ? '通过' : '待核对'];
    }))}
    <p>${esc(interpretation)}</p>
    </details>
    ${sample?.mapping_present !== true ? '' : matched ? renderDemandPagemapPanel(sample, { pairSamples: readings, pairLabels: ['禁用大页建议', '使用大页建议'], caseRecord: pair[0], peerCaseRecord: pair[1], findings: state.report?.diagnosis?.findings }) : (sample ? renderDemandPagemapPanel(sample, { caseRecord: c, findings: state.report?.diagnosis?.findings }) : '')}
    ${process && sample ? demandProcessPanel() : ''}
    ${demandTimeline(c, pair, phase)}
    ${demandRepeatReview(rounds, phase, c.parameters)}
    ${baseline ? `<p class="detail-copy"><a href="${esc(baseline.href)}">返回原版 malloc 实验</a></p>` : ''}
  </details>`;
}

function readingDelta(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  const delta = current - previous;
  return {
    delta: delta === 0 ? '与上步相同' : `较上步 ${delta > 0 ? '+' : '−'}${kib(Math.abs(delta))}`,
    tone: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'
  };
}

function demandStepReadings(sample, previous) {
  if (sample.phase === 'before_alloc') return [['整进程 RSS', kib(sample.process_rss_kib)]];
  const rss = demandMeasurement(sample, 'rss_kib');
  const prior = demandMeasurement(previous, 'rss_kib');
  const faults = demandMeasurement(sample, 'action_minor');
  const mapping = sample.mapping_present === false ? '无映射' : kib(demandMeasurement(sample, 'size_kib'));
  return [
    ['目标映射大小', mapping],
    ['目标映射 RSS', kib(rss), readingDelta(rss, prior)],
    ['本步进程次缺页', faults === null ? '—' : faults.toLocaleString('zh-CN') + ' 次']
  ];
}

function demandExtraReadings(sample, previous) {
  if (sample.mapping_present !== true) return '';
  const huge = demandMeasurement(sample, 'huge_kib');
  const previousHuge = demandMeasurement(previous, 'huge_kib');
  const rows = [['匿名大页', kib(huge), previousHuge !== null && huge > previousHuge
    ? {delta: `较上步 +${kib(huge - previousHuge)}`} : null]];
  if (sample.phase.startsWith('write_')) {
    const current = demandMeasurement(sample, 'count');
    const prior = demandMeasurement(previous, 'count');
    rows.push(['本步写入位置', Number.isSafeInteger(current) && Number.isSafeInteger(prior) && current >= prior
      ? (current - prior).toLocaleString('zh-CN') + ' 个' : '—']);
    if (sample.action_major > 0) rows.push(['本步主缺页', sample.action_major + ' 次']);
  }
  return sampleReadings(rows);
}

function demandPairSummary(c, sample, pair, row) {
  const sides = [row.disabled, row.enabled];
  const labels = ['禁用大页', '建议大页'];
  const selected = pair.indexOf(c);
  if (sample.phase === 'freed' && sides.every(s => s.mapping_present === false)) {
    return '<p class="memory-result">两组的原地址都已无映射，RSS 无读数。</p>';
  }
  const baseline = sample.phase === 'before_alloc';
  const headers = baseline ? ['大页策略', '整进程 RSS'] : ['大页策略', '映射 RSS', '匿名大页', '本步次缺页'];
  const rows = sides.map((s, i) => baseline ? [labels[i], kib(s.process_rss_kib)] : [
    labels[i], kib(demandMeasurement(s, 'rss_kib')), kib(demandMeasurement(s, 'huge_kib')),
    demandMeasurement(s, 'action_minor')?.toLocaleString('zh-CN') ?? '—'
  ]);
  return `<div class="policy-pair">${table(headers, rows, selected)}</div>`;
}

function renderDemandVisualBar(sample) {
  const rss = demandMeasurement(sample, 'rss_kib');
  const size = demandMeasurement(sample, 'size_kib');
  if (rss === null || !size) return '';
  if (rss > size) return '<p class="integrity-warning">RSS 超出目标映射大小，请核对本步 smaps。</p>';
  const percent = rss / size * 100;
  const pctLabel = percent === 0 ? '0%' : percent < 0.1 ? '< 0.1%'
    : rss < size && percent > 99.9 ? '> 99.9%' : Number(percent.toFixed(1)) + '%';
  const huge = demandMeasurement(sample, 'huge_kib');
  return `<div class="demand-visual-bar" role="note" aria-label="目标映射的驻留比例">
    <div class="dvb-head"><strong>已驻留 ${esc(pctLabel)}</strong>
      ${huge > 0 ? `<span>其中匿名大页 ${esc(kib(huge))}</span>` : ''}
    </div>
    <div class="dvb-track" aria-hidden="true"><div class="dvb-fill" style="width:${Math.min(percent, 100)}%"></div></div>
  </div>`;
}

function renderStackVisualBar(sample, limitKib, outcome, isLast) {
  if (!sample || !Number.isFinite(limitKib) || limitKib <= 0 || !Number.isFinite(sample.size_kib)) return '';
  const sizeKib = Math.max(0, sample.size_kib);
  const hasRss = Number.isFinite(sample.rss_kib);
  const rssKib = hasRss ? Math.max(0, sample.rss_kib) : null;
  const hitLimit = Boolean(isLast && outcome?.signal === 11);
  const ratio = Math.min(100, Math.max(2, (sizeKib / limitKib) * 100));
  const rssRatio = hasRss ? Math.min(ratio, Math.max(1, (rssKib / limitKib) * 100)) : 0;
  return `<div class="stack-visual-bar${hitLimit ? ' is-overflow' : ''}" role="note" aria-label="栈生长水位与上限红线">
    <div class="dvb-head">
      <strong>栈上限 ${esc(kib(limitKib))}</strong>
      <span>当前映射占上限的 ${(sizeKib / limitKib * 100).toFixed(1)}%</span>
    </div>
    <div class="stack-track" aria-hidden="true">
      <div class="stack-mapped" style="width:${ratio}%"></div>
      ${hasRss ? `<div class="stack-rss" style="width:${rssRatio}%"></div>` : ''}
      <span class="stack-redline" title="栈上限红线 ${esc(kib(limitKib))}">红线 ${esc(kib(limitKib))}</span>
    </div>
  </div>`;
}

// Predictions live only for this replay. Keep them separate from saved answers.
const pagePredictions = new WeakMap();
const predictionChoices = [
  ['00', '未驻留，未写到'], ['10', '已驻留，未写到'],
  ['11', '已驻留，已写到'], ['01', '未驻留，已写到']
];

function pagePrediction(samples, trace, index) {
  const current = trace.rows[index];
  if (!current) return '';
  const {page_index, vaddr} = trace.selected;
  const guesses = pagePredictions.get(samples);
  const key = stage => [page_index, vaddr, stage.phase].join(':');
  const answer = guesses?.get(key(current));
  const entry = current.entry;
  let feedback = '';
  if (answer) {
    const guess = predictionChoices.find(([value]) => value === answer)[1];
    let check = '同一地址的记录不完整，本步无法核对两项预测。';
    if (typeof entry?.expected_written === 'boolean') {
      const resident = (answer[0] === '1') === entry.present;
      const written = (answer[1] === '1') === entry.expected_written;
      check = resident && written ? '两项都与记录一致。'
        : '本步' + (entry.present ? '已驻留' : '未驻留') + '，实验循环' +
          (entry.expected_written ? '已写到' : '未写到') + '。' +
          (!resident && written ? '再看 Present 位。' : resident ? '再看循环的写入范围。' : '分别核对 Present 位和写入范围。');
    }
    feedback = `<p class="tracker-feedback" role="status">你预测 #${page_index} ${guess}。${check}</p>`;
  }
  const next = trace.rows[index + 1];
  if (!next || !entry) return feedback;
  const saved = guesses?.get(key(next));
  return feedback + `<label class="tracker-predict">下一步${next.label}，#${page_index} 会怎样？
    <select data-page-prediction="${esc(key(next))}">
      <option value="">先猜一猜（可跳过）</option>
      ${predictionChoices.map(([value, label]) => `<option value="${value}"${saved === value ? ' selected' : ''}>${label}</option>`).join('')}
    </select></label>`;
}

function renderDemandPageTrackerBody(samples, activePhase) {
  const trace = demandPageTrace(samples, activePhase, state.trackedPage);
  if (!trace) return '';
  const {baseEntries, selected, rows: phaseSamples} = trace;
  state.trackedPage = selected.page_index;

  const pageLabel = entry => {
    const fallback = `第 ${entry.page_index} 页`;
    return entry.label === fallback ? humanPageName(entry) : `#${entry.page_index} ${entry.label}`;
  };
  const humanPageName = entry => `第 ${entry.page_index + 1} 页（编号 #${entry.page_index}）`;
  const activeIdx = phaseSamples.findIndex(item => item.phase === activePhase);
  const currentSample = activeIdx >= 0 ? phaseSamples[activeIdx] : null;
  const currentEntry = currentSample?.entry;
  const prevSample = activeIdx > 0 ? phaseSamples[activeIdx - 1] : null;
  const prevEntry = prevSample?.entry;
  const freedSample = samples.find(sample => sample.phase === 'freed');

  let spotlightHtml = '';
  if (currentEntry) {
    const isNowPresent = currentEntry.present;
    const justFlipped = prevEntry?.present === false && isNowPresent;
    const firstWrite = prevEntry?.expected_written === false && currentEntry.expected_written === true;
    let actionBadge = '本轮没有记录这页的写入范围。';
    if (activePhase === 'allocated') {
      actionBadge = '申请完成，实验的写入循环还没开始。';
    } else if (firstWrite) {
      const letter = {write_quarter: 'A', write_half: 'B', write_all: 'C'}[activePhase];
      actionBadge = `这一步第一次写到这页，写入字符 ${letter}。`;
    } else if (currentEntry.expected_written === false) {
      actionBadge = '写入循环还没走到这页。';
      if (justFlipped && currentSample.hugeKiB > 0) {
        actionBadge += '大页可能同时覆盖相邻位置。';
      }
    } else if (currentEntry.expected_written === true) {
      actionBadge = prevEntry?.expected_written === true
        ? '前面的步骤已经写过这页，这一步继续往后写。'
        : '到这一步，写入范围已经包含这页。';
    }
    const cardStateCls = isNowPresent ? (justFlipped ? 'is-present is-flipped' : 'is-present') : 'is-absent';
    const statusHeadline = isNowPresent ? '已经驻留物理内存' : currentEntry.swapped ? '这页已经换出' : '还没驻留物理内存';
    const presentValue = justFlipped ? '本步刚驻留 0→1' : 'Present = ' + Number(isNowPresent);
    spotlightHtml = `<div class="tracker-spotlight" aria-live="polite">
      <div class="spot-flow">
        <div class="spot-action${firstWrite ? ' is-action-lit' : ''}">
          <small>程序写到这页了吗？</small>
          <strong>${esc(actionBadge)}</strong>
        </div>
        <div class="spot-card ${cardStateCls}">
          <small>${esc(presentValue)}</small>
          <strong>${esc(statusHeadline)}</strong>
        </div>
      </div>
    </div>`;
  } else if (activePhase === 'freed') {
    spotlightHtml = `<div class="tracker-spotlight" aria-live="polite">
      ${esc(demandRelease(freedSample))}
      下方是释放前的驻留记录。</div>`;
  } else if (activeIdx >= 0) {
    spotlightHtml = '<p>这一步没有采到该地址的页表项。</p>';
  }

  const timelineHtml = phaseSamples.map(({ phase, label, revealed, entry }) => {
    const isNow = phase === activePhase;
    let stateText = revealed ? '该地址无采样' : '进入这一步后查看';
    let stateClass = '';
    if (entry?.present) {
      stateText = entry.pfn ? `Present = 1 · PFN ${formatHex(entry.pfn)}` : 'Present = 1 · PFN 不可见';
      stateClass = ' is-present';
    } else if (entry) {
      stateText = entry.swapped ? 'Present = 0 · 已换出（Swapped = 1）' : 'Present = 0 · 采样时未驻留';
      stateClass = ' is-absent';
    }
    const written = entry?.expected_written;
    return `<div class="tracker-stage${stateClass}${isNow ? ' is-now' : ''}"${isNow ? ' aria-current="step"' : ''}>
      <span class="tracker-stage-name">${esc(label)}${isNow ? '（当前）' : ''}</span>
      <strong class="tracker-stage-state">${esc(stateText)}</strong>
      ${typeof written === 'boolean' ? `<span class="tracker-stage-write">${written ? '已包含实验写入位置' : '未包含实验写入位置'}</span>` : ''}
    </div>`;
  }).join('');

  const pageTip = entry => `第 ${entry.page_index + 1} 页（编号 #${entry.page_index}）：${entry.label}`;

  const primaryIds = [1, 0, 32768];
  const preferred = primaryIds.map(id => baseEntries.find(e => e.page_index === id)).filter(Boolean);
  const primary = preferred.length ? preferred : baseEntries;
  const others = baseEntries.filter(entry => !primary.includes(entry));
  const pick = entry => `<button type="button" class="tracker-pick" data-track-page="${entry.page_index}" aria-pressed="${entry === selected}" title="${esc(pageTip(entry))}">${esc(pageLabel(entry))}</button>`;
  return `<div class="tracker-head">
      <strong>跟踪一页</strong>
      <div class="tracker-picks" role="group" aria-label="选择抽样页">${primary.map(pick).join('')}</div>
      ${others.length ? `<details class="tracker-more"${others.includes(selected) ? ' open' : ''}><summary>其余分段边界页</summary>
        <div class="tracker-picks">${others.map(pick).join('')}</div></details>` : ''}
    </div>
    ${spotlightHtml}
    ${pagePrediction(samples, trace, activeIdx)}
    <details class="tracker-history">
      <summary><span class="tracker-sub">当前跟踪 #${selected.page_index}</span> · 查看四次采样</summary>
      <div class="spot-title-row">
        <span class="spot-page-tag">${esc(humanPageName(selected))} · ${esc(selected.label)}</span>
        <code class="spot-vaddr">${esc(formatHex(selected.vaddr))}</code>
      </div>
      <div class="tracker-timeline">${timelineHtml}</div>
      <div class="tracker-legend">页号从 0 开始。Present 为 1 表示已驻留，PFN 是物理页框号。</div>
    </details>`;
}

function renderDemandPageTracker(samples, activePhase) {
  const body = renderDemandPageTrackerBody(samples, activePhase);
  if (!body) return '';
  return `<section class="page-tracker" id="demand-page-tracker" aria-label="选一页跟踪按需调页">${body}</section>`;
}

function renderMemorySteps(c, cases) {
  const demand = c.suite === 'demand512';
  const controlled = demand && Boolean(c.parameters.thp_advice);
  const processThp = controlled && Boolean(c.parameters.process_thp);
  const regularThp = controlled && !processThp;
  const steps = demand ? demandSteps(c) : stackSteps(c);
  state.phase = Math.max(0, Math.min(state.phase, steps.length - 1));
  const step = steps[state.phase], sample = step?.sample;
  const last = state.phase === steps.length - 1;
  const rounds = controlled ? demandRepeatReadings(state.report, sample?.phase || 'before_alloc') : [];
  const practice = demandExerciseReadings(rounds.find(row => row.repeat === c.parameters.repeat));
  const title = !demand ? '递归时，栈能长多大？'
    : processThp ? '进程开关如何影响透明大页？'
    : controlled ? '透明大页能减少缺页吗？' : '申请 512 MiB，何时占用物理内存？';
  const samples = c.data?.samples || [];
  const firstDemand = cases.findIndex(item => item.suite === 'demand512' && !item.parameters.thp_advice);
  const firstRegularThp = cases.findIndex(item => item.suite === 'demand512' && Boolean(item.parameters.thp_advice) && !item.parameters.process_thp);
  const firstProcessThp = cases.findIndex(item => item.suite === 'demand512' && Boolean(item.parameters.thp_advice) && Boolean(item.parameters.process_thp));
  const firstStack = cases.findIndex(item => item.suite === 'stack');
  const switchTab = (label, active, idx, fallbackReplay) => idx >= 0
    ? `<button type="button" data-condition="${idx}" data-reset-step="1" aria-pressed="${active}">${label}</button>`
    : `<a class="condition-tab" href="/labs/3.3?replay=${fallbackReplay}">${label}</a>`;
  const modeSwitcher = `<div class="lesson-conditions" role="group" aria-label="切换 3.3 子实验">
    <span class="conditions-label">课内主线</span>
    ${switchTab('按需调页', demand && !controlled, demand && !controlled ? state.selected : firstDemand, 'demand512')}
    ${switchTab('栈增长', !demand, !demand ? state.selected : firstStack, 'stack')}
    <span class="conditions-divider" aria-hidden="true"></span>
    <span class="conditions-label is-secondary">进阶对照</span>
    ${switchTab('大页对照', regularThp, regularThp ? state.selected : firstRegularThp, 'demand512-thp')}
    ${switchTab('进程开关', processThp, processThp ? state.selected : firstProcessThp, 'demand512-thp-disable')}
  </div>`;
  const controlledSelector = controlled ? `<label class="replay-picker">当前组 <select id="case-select">${cases.map((item, i) => {
    if (item.suite !== 'demand512' || !item.parameters.thp_advice) return '';
    const label = item.parameters.thp_advice === 'on' ? '建议大页' : '禁用大页';
    return `<option value="${i}" ${i === state.selected ? 'selected' : ''}>${label} · 第 ${esc(item.parameters.repeat)} 轮</option>`;
  }).join('')}</select></label>` : '';
  const stackCases = new Map();
  for (const [i, item] of cases.entries()) {
    if (item.suite !== 'stack') continue;
    const key = item.parameters.limit_kib;
    if (!stackCases.has(key) || item === c) stackCases.set(key, i);
  }
  const stackConditions = !demand && stackCases.size > 1 ? `<div class="lesson-conditions" aria-label="对照不同递归条件"><span class="conditions-label">栈上限</span>${[...stackCases].map(([limit, i]) =>
    `<button data-condition="${i}" aria-pressed="${i === state.selected}">${cases[i].parameters.mode === 'normal' ? '有限递归' : '持续递归'} · ${kib(limit)}</button>`).join('')}</div>` : '';
  const rawOpts = sample ? {phase: sample.phase, stepLabel: step.title, count: sample.count,
    occurrence: samples.filter(s => s.phase === sample.phase).indexOf(sample), vmaStart: sample.mapping_header?.split('-')[0]} : {recordKind: 'outcome'};
  const outcome = c.data?.outcome;
  const stackStage = last && outcome ? 2 : state.phase;
  const exitSummary = outcome?.signal
    ? `终止信号 ${outcome.signal}${outcome.signal === 11 ? ' · SIGSEGV' : ''}`
    : `正常退出 · 退出码 ${outcome?.exit_code ?? '—'}`;
  const stackBadge = !demand && outcome
    ? `<span class="status-badge ${outcome.signal ? 'is-danger' : 'is-ok'}">${esc(exitSummary)}</span>`
    : '';
  const reading = !step ? '' : demand ? ['allocated','write_quarter','write_all'].map((p,i) =>
    ['申请后','写到 ¼','写完'][i] + ' RSS ' + kib(demandMeasurement(samples.find(s => s.phase === p), 'rss_kib'))).join('，')
    : `栈上限 ${kib(c.parameters.limit_kib)}，最后采到第 ${samples.at(-1)?.count ?? '—'} 层，${outcome?.signal ? '终止信号 ' + outcome.signal : '退出码 ' + (outcome?.exit_code ?? '未记录')}`;
  const next = demand ? '<a class="btn-link primary" href="/#topic=baseline">继续 COW →</a>' : '<button type="button" class="primary" data-open-notes aria-controls="replay-notes">记下实验结果 →</button>';
  const runHint = `在${runTargetLabel()}重新采集，完成后对照两次读数。`;
  const pair = controlled ? demandPair(state.report.cases, c) : [];
  const matched = controlled && sample ? demandPairTimeline(pair).find(row => row.phase === sample.phase) : null;
  const comparison = matched ? demandPairSummary(c, sample, pair, matched) : '';
  const pageTrackerHtml = demand && !controlled && sample ? renderDemandPageTracker(samples, sample.phase) : '';
  const showTracker = sample?.mapping_present === true && sample.phase !== 'freed';
  const codeTrace = buildCodeTrace(
    demand ? (controlled ? 'demand512-thp' : 'demand512') : 'stack',
    demand ? (sample?.phase || 'before_alloc') : stackStage,
    demand
      ? { thpAdvice: c.parameters.thp_advice, processThp: c.parameters.process_thp }
      : { limitKib: c.parameters.limit_kib, frameBytes: c.data?.condition?.frame_bytes }
  );
  const codePanel = renderCodeTracePanel(codeTrace);

  const briefHtml = renderOriginalLabBrief(
    demand ? (controlled ? 'demand512-thp' : 'demand512') : 'stack',
    demand
      ? { thpAdvice: c.parameters.thp_advice, processThp: c.parameters.process_thp }
      : { limitKib: c.parameters.limit_kib, frameBytes: c.data?.condition?.frame_bytes }
  );

  const prevSample = steps[state.phase - 1]?.sample;
  const stackReadingItems = !demand && sample ? [
    ['栈映射大小', kib(sample.size_kib), readingDelta(sample.size_kib, prevSample?.size_kib)],
    ['栈映射 RSS', kib(sample.rss_kib), readingDelta(sample.rss_kib, prevSample?.rss_kib)]
  ] : [];

  const summary = !step ? missingReading() : `<div class="memory-action">
    <p><strong>程序</strong>${esc(step.program)}</p><p><strong>Linux</strong>${esc(step.kernel)}</p>
  </div>`;
  const readings = !sample ? '' : !demand
    ? sampleReadings(stackReadingItems) + renderStackVisualBar(sample, c.parameters.limit_kib, outcome, last)
    : comparison || (controlled ? '<p class="integrity-warning">缺少可配对的记录，仅展示当前组。</p>' : '')
      + sampleReadings(demandStepReadings(sample, prevSample)) + renderDemandVisualBar(sample);
  const pageDetails = demand && !controlled && showTracker
    ? renderDemandPagemapPanel(sample, {caseRecord: c, findings: state.report?.diagnosis?.findings}) : '';
  const raw = !step ? '' : controlled ? demandPolicyPanel(c, sample, rounds, practice, pair, matched)
    : `<details class="secondary-fold memory-data"${pageDetails ? ' id="demand-pagemap-fold"' : ''}>
      <summary>查看实验数据${pageDetails ? '与页表' : ''}</summary>
      ${demand ? demandExtraReadings(sample, prevSample) : ''}
      <div class="raw-links">${evidenceButtons(c, {...rawOpts, labels: demand
        ? {smaps: '找映射大小和 RSS（smaps）', pagemap: '查抽样页的 Present（pagemap）', jsonl: '本步采样（JSONL）'}
        : {smaps: '栈映射（smaps）', jsonl: '退出状态与采样（JSONL）'}}, ['jsonl','smaps','pagemap','kernel'])}</div>
      ${!showTracker ? pageTrackerHtml : ''}${pageDetails}
    </details>`;
  const practiceHtml = !controlled && (last || !step)
    ? lessonPractice(c.suite, demand ? '复做按需调页' : '复做栈上限对照', reading, '', runHint) : '';
  const retry = demand && !controlled && last && canCollect(state.config)
    ? '<button type="button" id="run-demand-thp">采集三轮大页对照</button>' : '';
  const values = last && demand ? c.data?.values : null;
  const trial = state.lessonTrial;
  const showTrial = trial?.lesson === c.suite && ((trial.from === state.id && trial.index === state.selected)
    || (trial.to === state.id && trial.toIndex === state.selected));
  const lessonName = processThp ? '进程开关' : controlled ? '大页对照' : demand ? '按需调页' : '栈增长';
  $('#content').innerHTML = `<section class="seq-reading focused-lesson memory-lesson${demand ? ' demand-reading' : ''}">
    <header class="focus-intro"><small class="question-kicker">实验 3.3 · ${lessonName} · ${replayOriginLabel(state.report)}</small>
      <h1>${title}</h1>${briefHtml}</header>
    ${modeSwitcher}${stackConditions}${steps.length ? stepNavigation(steps.map(s => s.title), state.phase, 'data-course-step') : ''}
    <section class="seq-panel" id="sequence-result">
      <div class="panel-title-row"><h2 id="memory-heading">${esc(step?.question || '缺少采样')}</h2>${last ? stackBadge : ''}${controlledSelector}</div>
      ${summary}
      ${step && c.validation?.status !== 'passed' ? `<p class="integrity-warning">本次实测与预期有差异。<a href="/#${new URLSearchParams({run:state.id,topic:'evidence'})}">查看核对结果</a></p>` : ''}
      ${readings}
      ${values ? `<p class="detail-copy">释放前核对了 ${esc(values.checked.toLocaleString('zh-CN'))} 个位置，${esc(values.mismatches)} 处不一致。</p>` : ''}
      ${showTracker ? pageTrackerHtml : ''}
      ${step ? codePanel : ''}${raw}
      ${demand && sample ? `<div class="lesson-note-action"><a class="note-inline-link" href="${esc(worksheetHref(c, sample, pageTrackerHtml ? state.trackedPage : null))}">去做课内练习 →</a>
        ${last && !controlled ? `<a class="note-inline-link" href="/lesson${new URLSearchParams(globalThis.location?.search || '').get('verification') === '1' ? '?verification=1' : ''}#student-design">用自己的 C 代码做对比 →</a>` : ''}
        ${last ? '<a class="note-inline-link" href="/labs/3.3?replay=stack">看栈增长 →</a>' : ''}</div>` : ''}
      ${practiceHtml || retry ? `<details class="secondary-fold memory-retry"${showTrial ? ' open' : ''}><summary>重新采集</summary>${practiceHtml}${retry}</details>` : ''}
      ${step ? stepControls(state.phase, steps.length, next) : ''}
    </section></section>`;
  if (pageTrackerHtml) {
    const trackerHost = $('#demand-page-tracker');
    trackerHost?.addEventListener('change', ({target}) => {
      const key = target.dataset.pagePrediction;
      if (!key) return;
      if (!pagePredictions.has(samples)) pagePredictions.set(samples, new Map());
      const guesses = pagePredictions.get(samples);
      if (predictionChoices.some(([value]) => value === target.value)) guesses.set(key, target.value);
      else guesses.delete(key);
    });
    trackerHost?.addEventListener('click', event => {
      const btn = event.target.closest('[data-track-page]');
      if (!btn) return;
      const historyOpen = trackerHost.querySelector('.tracker-history')?.open;
      state.trackedPage = Number(btn.dataset.trackPage);
      trackerHost.innerHTML = renderDemandPageTrackerBody(samples, sample.phase);
      const worksheet = $('.lesson-note-action a');
      if (worksheet) worksheet.href = worksheetHref(c, sample, state.trackedPage);
      if (historyOpen) trackerHost.querySelector('.tracker-history').open = true;
      trackerHost.querySelector('[aria-pressed="true"]')?.focus?.({ preventScroll: true });
    });
  }
  if (controlled) {
    bindDemandTimeline();
    bindDemandEvidencePractice(practice, c, sample?.phase);
    bindDemandProcessPanel(c.parameters, sample?.phase);
  }
  const inlinePsTarget = $('.brief-original-ps');
  if (inlinePsTarget) loadOriginalPs(inlinePsTarget);
}

function renderGroup3() {
  const suites = ['link-dynamic', 'link-static', 'sequence', 'demand512', 'stack'];
  const names = { 'link-dynamic': '3.1 动态链接', 'link-static': '3.1 静态链接', sequence: '3.2 连续 malloc', demand512: '3.3 按需调页 512 MiB', stack: '3.3 栈增长 / 溢出' };
  const intro = `<div class="course-intro">
    <small class="question-kicker">实验第 3 组 · 链接、调页与栈</small>
    <h2>从程序装入到栈溢出</h2>
    <p>对比同一段代码在静态/动态链接下的映射差异；在同进程里连续申请三块内存；按原课例分批写入 512 MiB；以及观察递归深度超过栈限制时的段错误（SIGSEGV）。</p>
    ${canCollect(state.config) ? `<div class="sequence-controls">
      <button id="run-group3" class="primary">重新采集第 3 组实验</button>
      <span class="picker-hint">每项重复 3 次，共 24 组数据</span>
    </div>` : ''}
  </div>`;
  const cases = state.report.cases.filter(c => suites.includes(c.suite));
  if (!cases.length) {
    $('#content').innerHTML = intro + '<p class="empty">这份记录里没有第 3 组实验。可在顶部更换记录。' +
      (canCollect(state.config) ? '也可以从侧栏重新采集第 3 组。' : '') + '</p>';
    return;
  }
  state.selected = Math.min(state.selected, cases.length - 1);
  const c = cases[state.selected], d = c.data;
  if (c.suite === 'demand512' || c.suite === 'stack') return renderMemorySteps(c, cases);
  const selector = `<label class="selector"><span>选择要看的实验：</span><select id="case-select">${cases.map((x, i) => `<option value="${i}" ${i === state.selected ? 'selected' : ''}>${names[x.suite]} ${x.parameters.mode || ''} ${x.parameters.limit_kib ? x.parameters.limit_kib + ' KiB' : ''} · 第 ${x.parameters.repeat} 次</option>`).join('')}</select></label>`;
  let detail = '';
  if (d?.symbols) detail = table(['对象', '虚拟地址', '权限', '所在映射'], d.symbols.map(x => [x.name, '0x' + x.address, x.mapping.permissions, x.mapping.header])) + `<p class="detail-copy">动态链接器（解释器）：${d.interpreter ? '有' : '无（静态链接）'} · 依赖共享库：${esc(d.needed.join(', ') || '无')}</p><details class="secondary-fold"><summary>展开 ELF 段与运行映射详情</summary><pre>${esc(JSON.stringify(d.segments, null, 2))}</pre></details>`;
  if (d?.actions) detail = table(['动作', '这一步捕获的系统调用'], d.actions.map(x => [x.action, x.syscalls.join('\n') || '无新增系统调用'])) + `<details class="secondary-fold"><summary>展开各阶段三块地址与映射详情</summary><pre>${esc(JSON.stringify(d.samples.map(s => ({ phase: s.phase, program_break: s.program_break, blocks: s.blocks })), null, 2))}</pre></details>`;
  const countLabel = c.suite === 'sequence' ? '已分配块数' : '动作计数';
  const samples = d ? table(['阶段', countLabel, '映射大小', '已驻留物理内存 (RSS)', '本步次缺页', '累计次缺页'], d.samples.map(s => [s.phase, s.count, kib(c.suite === 'sequence' ? s.related_size_kib : s.size_kib), kib(c.suite === 'sequence' ? s.related_rss_kib : s.rss_kib), s.action_minor, s.total_minor])) : '';

  $('#content').innerHTML = (c.suite.startsWith('link-') ? lab31Return : '') + intro + `<div class="experiment${c.suite.startsWith('link-') ? ' lab31-replay' : ''}"><div class="observation">
    ${selector}
    <p class="muted">检查状态：${c.validation.status === 'passed' ? '全部核对通过' : esc(c.validation.status)}</p>
    ${samples}${detail}
    <p class="detail-copy">上表统计的是目标内存映射的已驻留物理内存（RSS）。要核对指导书第 12 页的整进程统计，可在<a href="/labs/3.3#original-demand">实验 3.3 页面展开原版五次 ps 输出</a>，或<a href="/lesson">记录思考题小结</a>。</p>
    ${c.error ? `<pre>${esc(JSON.stringify(c.error, null, 2))}</pre>` : ''}
    ${c.artifacts ? `<div class="raw-links">${evidenceButtons(c)}</div>` : ''}
  </div>${diagnosisHTML(findingFor([c.id], ['group3', 'incomplete_evidence']))}</div>${lab31Navigation(c)}`;
}

function renderGroup4() {
  const names = { 'g4-fork': '4.1 fork / exec / wait', 'g4-pthread': '4.2 pthread 多线程', 'g4-uthread': '4.3 用户级线程', 'g4-pipe': '4.4 匿名管道', 'g4-bank': '4.4 共享账户同步' };
  const modes = { normal: 'exec 成功', 'exec-failure': 'exec 失败对照', unsafe: '故意无锁（观察并发冲突）', mutex: '互斥锁保护', 'round-robin': '协作轮转', blocking: '阻塞调用影响', basic: '传递字符串', eof: '关闭全部写端', eagain: '空管道保留写端', epipe: '忽略 SIGPIPE', sigpipe: '默认 SIGPIPE 终止', comparison: '无锁与互斥对照', condition: '条件变量等待存款', transfer: '按账户顺序加锁防死锁' };
  const events = { begin: '开始', before_exec: 'exec 前', after_exec: 'exec 后', parent_after_fork: '父进程 fork 返回', exec_error: 'exec 失败', summary: '结果', worker_start: '线程启动', worker_end: '线程结束', created: '分配用户栈', dispatch: '调度切换', step: '运行一步', finished: '结束返回', block_begin: '阻塞开始', block_end: '阻塞结束', sent: '发送', received: '接收', empty_with_writer: '有写端的空读', before_write: '无读端的写入', write_result: '写入结果', deposit_worker: '存款线程', counter_result: '计数结果', waiting: '等待余额', deposited: '存入并唤醒', withdrawn: '取款成功', transferred: '转账成功' };
  const intro = `<div class="course-intro">
    <small class="question-kicker">实验第 4 组 · 进程与线程</small>
    <h2>进程与线程怎样隔离和协作？</h2>
    <p>先猜一猜：<code>fork</code> 之后父子进程打印出一样的变量地址，代表它们真的共享同一份物理内存吗？<code>pthread</code> 线程之间，全局变量和局部变量栈各自属于谁？</p>
    ${canCollect(state.config) ? `<div class="sequence-controls">
      <label>运行范围：<select id="group4-task">${[['all', '第 4 组全部'], ['4.1', '4.1 进程创建与替换'], ['4.2', '4.2 pthread 线程'], ['4.3', '4.3 用户级线程'], ['4.4', '4.4 管道与同步']].map(([v, t]) => `<option value="${v}" ${state.group4Task === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <button id="run-group4" class="primary">运行所选实验</button>
    </div>` : ''}
  </div>`;
  const cases = state.report.cases.filter(c => c.suite.startsWith('g4-'));
  if (!cases.length) {
    $('#content').innerHTML = intro + '<p class="empty">这份记录里没有第 4 组实验。可在顶部切换到「进程与线程」记录。</p>';
    return;
  }
  state.selected = Math.min(state.selected, cases.length - 1);
  const c = cases[state.selected], d = c.data;
  const selector = `<label class="selector"><span>选择实验项目：</span><select id="case-select">${cases.map((item, i) => `<option value="${i}" ${i === state.selected ? 'selected' : ''}>${names[item.suite]} · ${modes[item.parameters.mode]} · 第 ${item.parameters.repeat} 次</option>`).join('')}</select></label>`;

  let headers = ['事件', 'PID', '内核 TID', '线程编号', '值 / 余额', '期望值'];
  let values = r => [events[r.event] || r.event, r.pid, r.tid, r.worker, r.value ?? r.balance, r.expected];
  if (c.suite === 'g4-fork') {
    headers = ['事件', 'PID', 'PPID', '子进程 PID', '私有变量值', '退出码 / errno'];
    values = r => [events[r.event] || r.event, r.pid, r.ppid, r.child_pid, r.value, r.exit_code ?? r.errno];
  } else if (c.suite === 'g4-uthread') {
    headers = ['事件', '内核 TID', '用户线程', '步骤', '栈地址', '相对时间 (ms)'];
    values = r => [events[r.event] || r.event, r.tid, r.worker, r.step, r.stack_address ?? r.stack_base, ((r.time_ns - d.condition.time_ns) / 1e6).toFixed(2)];
  } else if (c.suite === 'g4-pipe') {
    headers = ['事件', 'PID', '读 / 写字节', 'errno', '信号', '传递文本'];
    values = r => [events[r.event] || r.event, r.pid, r.read_bytes ?? r.write_bytes, r.errno, r.signal, r.message];
  } else if (c.suite === 'g4-bank' && c.parameters.mode === 'transfer') {
    headers = ['事件', '线程', '来源 → 目标', '金额', '加锁顺序', '转后双方余额'];
    values = r => [events[r.event] || r.event, r.worker, r.from == null ? '' : r.from + '→' + r.to, r.amount, r.first_lock == null ? '' : r.first_lock + '→' + r.second_lock, r.from_balance == null ? r.value : r.from_balance + ' / ' + r.to_balance];
  }

  let addresses = '';
  if (c.suite === 'g4-pthread' && d) {
    addresses = table(['工作线程', '内核 TID', '全局变量地址（共享）', '共享堆地址', '各自栈地址（独立）'], d.samples.filter(s => s.event === 'worker_start').map(s => [s.worker, s.tid, s.address, s.heap_address, s.stack_address]));
  }
  const unsafe = c.parameters.mode === 'unsafe' || c.parameters.mode === 'comparison';

  $('#content').innerHTML = intro + `<div class="experiment process-events"><div class="observation">
    ${selector}
    <p class="muted">${c.validation.status === 'passed' ? '数据检查通过' : esc(c.validation.status)}${unsafe ? ' · 本组刻意未加锁，用来对照观察数据竞争算错的结果' : ''}</p>
    ${d ? table(headers, d.samples.map(values)) : ''}${addresses}
    ${d ? `<details class="secondary-fold"><summary>展开内核进程状态与汇总 JSON</summary><pre>${esc(JSON.stringify({ status: d.kernel_status, result: d.summary }, null, 2))}</pre></details>` : ''}
    ${c.error ? `<pre>${esc(JSON.stringify(c.error, null, 2))}</pre>` : ''}
    ${c.artifacts ? `<div class="raw-links">${evidenceButtons(c)}</div>` : ''}
    <div class="explanation-box"><span class="explain-tag">串联前后知识</span><p>fork 后父子各自改写私有变量互不干扰，这验证了父子进程的私有数据相互独立；要观察何时复制页面，再看“写时复制”的 PSS 对照；pthread 共享全局和堆地址、只保留各自独立的栈，可以切到“程序地址”页对照看。</p></div>
  </div>${diagnosisHTML(findingFor([c.id], ['group4', 'incomplete_evidence']))}</div>`;
}

export { renderLayout, renderGroup3, renderGroup4, renderCourse };
