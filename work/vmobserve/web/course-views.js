import { $, state, labels, esc, kib, table, api, download, canCollect, demandCollectionMode, runTargetLabel, diagnosisHTML, findingFor, evidenceButtons, loadOriginalPs, stepNavigation, stepExplanation, stepControls, sampleReadings, lessonPractice, missingReading, demandPair, url, replayOriginLabel } from './ui.js';
import { newestReplay, viewCases, demandEnvironmentReplays, demandProcessCandidates } from './curriculum.js';
import { demandPracticeEvidence, practiceAttemptSchema } from './practice-data.js';
import { demandPairTimeline, demandMetricData, demandRepeatReadings, demandRepeatMetric, demandMeasurement, demandExerciseReadings, gradeDemandExercise } from './comparison-data.js';
import { formatHex, normalizePagemap, parseHexBigInt, renderDemandPagemapPanel } from './pagemap-view.js';
import { buildCodeTrace, renderCodeTracePanel, renderActionSyncBanner, renderStepPrompt, renderStepTakeaway, renderOriginalLabBrief } from './code-trace.js';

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
  { title: '写完全部页位置', code: '按页写入剩余所有位置', question: '为什么测到的“相关映射 RSS”有时比申请的字节数还大？', theory: '因为 malloc 块可能和其他管理信息或对象共处同一段 VMA，RSS 统计的是整段映射的物理占用；而即使每页只写 1 字节，内核也是整页整页分配物理内存。' },
  { title: '释放之后', code: 'free(memory)', question: '调用 free 之后，原来那段映射一定会立刻从 smaps 里消失吗？', theory: 'free 只是把内存交还给用户态分配器。大块（mmap 分配）通常会立刻 munmap 归还内核；小块（brk 堆区）往往被分配器留在进程里给下次复用。记住释放后的指针千万不要再读写。' }
];

function worksheetHref(c, sample) {
  const query = new URLSearchParams({run: state.id, case: c.id});
  if (sample?.phase) query.set('phase', sample.phase);
  if (new URLSearchParams(globalThis.location?.search || '').get('verification') === '1') query.set('verification', '1');
  return `/lesson?${query}#case-observation`;
}

function renderCourse() {
  const cases = state.report.cases.filter(c => c.suite === 'course').sort((a,b) => b.parameters.requested_kib - a.parameters.requested_kib || a.parameters.repeat - b.parameters.repeat);
  if (!cases.length) { $('#content').innerHTML = missingReading(); return; }
  state.selected = Math.min(state.selected, cases.length - 1);
  state.phase = Math.min(Math.max(0,state.phase), courseSteps.length - 1);
  const c = cases[state.selected], step = courseSteps[state.phase], sample = c.data?.samples[state.phase];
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
    <section class="seq-panel" id="sequence-result"><h2>${esc(step.title)}</h2><p><code>${esc(step.code)}</code></p><p>${esc(step.question)}</p>
    ${sample ? sampleReadings([['累计写入位置',sample.written_positions],['目标映射 RSS',sample.mapping_present ? kib(sample.rss_kib) : '无目标映射'],['本步次缺页',sample.action_minor]]) : missingReading()}
    <p>${esc(step.theory)}</p><details class="secondary-fold"><summary>查看这一步的原文</summary><div class="raw-links">${evidenceButtons(c,{phase:sample?.phase,stepLabel:step.title},['jsonl','smaps'])}</div></details>
    ${sample && !last ? `<p>${noteLink}</p>` : ''}${stepControls(state.phase, courseSteps.length, sample ? noteLink : '')}</section></section>`;
}

const demandActions = {
  before_alloc: ['申请前', '申请内存前先拍一张快照，作为后面各步对照的起点。', '此时代码、栈等基础映射已经建好，程序还没向系统要目标大块。'],
  allocated: ['申请内存', '调用 malloc 申请 512 MiB，记下返回指针，先不写入。', '分配器取得一段虚拟地址。等程序第一次往里面写，内核再给触及的地址分配可写的物理页。'],
  write_quarter: ['写到 ¼', '从起点按固定步长写入值 A，写到 128 MiB。', '第一次写到尚未映射物理页的地址时，CPU 触发缺页异常。Linux 为匿名内存分配已清零的页、更新页表，再让程序继续写。这种无须读取磁盘的缺页计为次缺页。'],
  write_half: ['写到 ½', '从四分之一处接着写 B，写到 256 MiB 停下；前面写过的 A 保持不变。', '这一阶段访问新位置，目标映射的驻留量（RSS）可能继续增长。程序从上次停止处往后写。'],
  write_all: ['全部写完', '从一半处接着写 C，写到 512 MiB 末尾，预定位置全写过一遍。', '程序已触碰所有预定位置。这个时刻实际驻留多少，可以对照目标映射大小和 RSS。'],
  freed: ['释放后', '读回 A、B、C 核对内容，再调用 free。用旧地址查映射表。', '分配器可以用 munmap 把大块映射还给 Linux。查看这一步的 smaps，可以判断原地址所在的映射是否还在。']
};

function demandSteps(c) {
  return (c.data?.samples || []).map(sample => {
    let [title, program, kernel] = demandActions[sample.phase] || [sample.phase, '程序在这里记录了一次采样。', '可以用本步的原始映射核对驻留量。'];
    const stride = c.data?.condition?.stride;
    if (sample.phase === 'write_quarter' && Number.isSafeInteger(stride) && stride > 0) {
      program = `从起点写到 128 MiB，每隔 ${kib(stride / 1024)} 写 1 个字节（值 A）。`;
    }
    if (c.parameters.thp_advice && sample.phase === 'allocated') {
      program = '程序建立一段独立的 512 MiB 匿名映射，再对整段设置透明大页建议。';
      kernel = '映射建立后，内核可以等实际访问时再分配物理页。大页建议和实际驻留量可在下方对照。';
    }
    if (c.parameters.thp_advice && sample.phase === 'freed') {
      program = '程序读回 A、B、C 核对写入值，再用 munmap 释放整个保留区。';
      kernel = 'Linux 撤掉目标映射及两侧保护区。';
    }
    let result;
    if (sample.phase === 'before_alloc') {
      result = '申请前先看基线：整进程当前 RSS 为 ' + kib(sample.process_rss_kib) + '，下方将对比申请与写入后的变化。';
    } else if (sample.phase === 'allocated') {
      result = '只拿到了虚拟地址，物理页几乎还没动——直接对照下方“虚拟空间”与“实际用了多少物理内存”两个数。';
    } else if (sample.phase === 'freed') {
      result = sample.mapping_present ? '旧地址仍留在一段映射内，详情见下方读数。' : '本轮 smaps 里该映射已撤销，虚拟空间和物理驻留均归零。';
      if (c.data.values) result += ` 释放前校验 ${c.data.values.checked} 处写入，不一致 ${c.data.values.mismatches} 处。`;
    } else {
      const count = demandMeasurement(sample, 'count');
      const faultText = sample.action_major > 0 ? `（含 ${sample.action_major} 次主缺页）` : '';
      const hugeNote = sample.huge_kib > 0 ? `；本次启用匿名大页（${kib(sample.huge_kib)}），同大页内邻页会随大页一起驻留` : '';
      result = `${count === null ? '本步已完成按步长写入' : `本步写入已覆盖 ${count.toLocaleString('zh-CN')} 个页首位置`}${faultText}${hugeNote}——看下方亮起的较上步增量。`;
    }
    return {title, program, kernel, result, sample};
  });
}

function stackSteps(c) {
  const data = c.data;
  if (!data?.samples?.length) return [];
  const [first, ...recursive] = data.samples;
  const steps = [{
    title: '递归前', program: `子进程把栈上限设为 ${kib(data.condition.limit_kib)}，目标是递归 ${data.condition.target_depth} 层。先在进入第 1 层前采样。`,
    kernel: 'Linux 记下这个进程的栈上限，此时只为已经用到的栈页提供物理内存，不提前把上限全配满。',
    result: `准备进入第 1 层。看下方前两个数：当前栈映射大小为 ${kib(first.size_kib)}，RSS 只有 ${kib(first.rss_kib)}。`, sample: first
  }];
  if (recursive.length) {
    const last = recursive.at(-1);
    steps.push({title: '递归增长', program: `每往下递归一层，程序在栈上开出 ${kib(data.condition.frame_bytes / 1024)} 的局部数组并写入几个字节；前面各层的栈帧一直留着不回收。`,
      kernel: `递归推进时不断触碰新栈页。只要没超出 ${kib(data.condition.limit_kib)} 栈上限，Linux 就允许扩展栈映射，并在缺页时分配物理页。`,
      result: `采样器在进程结束前最后一次抓到第 ${last.count} 层（注意这不一定是程序止步的层数）：栈映射已由 ${kib(first.size_kib)} 扩到 ${kib(last.size_kib)}，RSS 由 ${kib(first.rss_kib)} 涨到 ${kib(last.rss_kib)}。`, sample: last});
  }
  if (data.outcome) {
    const {signal, exit_code} = data.outcome;
    const lastCount = data.samples.at(-1).count;
    steps.push({title: '进程结束', program: '父进程调用 wait4 等待子进程结束，并读取这次递归最终的退出状态。',
      kernel: signal === 11 ? `离开最后采样点继续递归时，栈终于撞穿了 ${kib(data.condition.limit_kib)} 上限。Linux 拒绝再扩栈，向子进程发送 11 号信号 SIGSEGV（段错误）强行终止。` :
        signal ? 'Linux 把终止子进程的信号报告给等待它的父进程。' : '递归顺利触底并层层返回，子进程退出后 Linux 回收其资源，并把退出码交给父进程。',
      result: signal
        ? `看清这两个区别：采样日志最后只抓到第 ${lastCount} 层（崩溃前最后一帧快照），真正标明死因的是系统返回的终止信号 ${signal}${signal === 11 ? '（SIGSEGV 段错误）' : ''}。展开下方“核对本步栈映射与退出状态记录”，再点“采样数据 JSONL”可核对上限 ${kib(data.condition.limit_kib)} 与退出状态。`
        : `设定栈上限 ${kib(data.condition.limit_kib)}，本次顺利完成最深 ${lastCount} 层采样并安全返回，子进程正常退出（退出码 ${exit_code}，未触发 SIGSEGV）。`});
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
  const rss = sample => sample.mapping_present ? kib(sample.rss_kib) : '无目标映射';
  const huge = sample => sample.mapping_present ? kib(sample.huge_kib) : '—';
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
          huge(disabled), huge(enabled), disabled.action_minor, enabled.action_minor]),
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

function demandPolicyPanel(c, sample, rounds, practice) {
  const recipe = c.parameters.thp_advice;
  if (!recipe) {
    const next = newestReplay('3.3', 'group3', 'demand512-thp');
    const collect = canCollect(state.config)
      ? '<button type="button" id="run-demand-thp">采集三轮策略对照</button>' : '';
    return `<section class="seq-panel demand-policy">
      <h2>同样写入 512 MiB，改一个条件再试</h2>
      <p>预测允许透明大页后，次缺页增量和目标映射的 RSS 会怎么变。</p>
      <div class="raw-links">${next ? `<a class="btn-link" href="${esc(next.href)}">查看透明大页实测对照 →</a>` : ''}${collect}</div>
      ${!next && !collect ? '<p class="detail-copy">可在 Linux 运行 <code>python3 work/run_all.py --suite demand512-thp</code> 生成对照。</p>' : ''}
    </section>`;
  }

  const repeat = c.parameters.repeat;
  const pair = demandPair(state.report.cases, c);
  const available = pair.length ? pair : [c];
  const phase = sample?.phase || 'before_alloc';
  const readings = available.map(item => item.data?.samples.find(row => row.phase === phase));
  const policyName = item => item.parameters.thp_advice === 'off' ? '禁用大页建议' : '使用大页建议';
  const matched = demandPairTimeline(pair).find(row => row.phase === phase);
  const observed = matched?.enabled.huge_kib;
  const process = c.parameters.process_thp;
  const blocked = pair[1]?.data?.condition?.process_thp_disabled === 1 && pair[1]?.data?.policy?.result === 0;
  const interpretation = !pair.length ? '本轮缺组或存在重复策略案例，当前仅展示所选案例。'
    : !matched ? '本轮缺少通过校验的配对证据。可查看已有原文和各组状态。'
    : !matched.disabled.mapping_present || !matched.enabled.mapping_present ? '本阶段至少一组缺少目标映射，驻留量无法配对。'
    : observed > 0 ? '使用大页建议组本步采到了匿名大页。对照缺页增量时，注意它是进程级计数。'
    : blocked ? '映射建议调用成功，进程级禁用读回为 1。本步的 AnonHugePages 实测为 0 KiB。'
    : '使用大页建议组在本步的匿名大页驻留为 0 KiB。可继续查看后续写入阶段。';
  const counterexample = process ? null : newestReplay('3.3', 'group3', 'demand512-thp-disable');
  const processLink = counterexample ? `<p class="detail-copy"><a href="${esc(counterexample.href)}">查看进程级禁用时的四分之一写入反例</a></p>` : '';
  const baseline = newestReplay('3.3', 'group3', 'demand512');
  return `<section class="seq-panel demand-policy" aria-labelledby="policy-title">
    <h2 id="policy-title">512 MiB 透明大页对照 · 第 ${esc(repeat)} 轮</h2>
    <p>两个独立进程各用一个带保护页的匿名映射。按相同的 4096 字节步长分批写入，仅切换映射的大页建议。</p>
    ${demandEnvironmentNav(c.parameters)}
    ${process ? `<p class="detail-copy">本轮两组进程条件均为${process === 'disable' ? '「禁用透明大页」' : '「解除透明大页禁用」'}。</p>` : ''}
    ${processLink}
    <div class="demand-prediction"></div>
    <details class="secondary-fold demand-evidence"><summary>${practice ? '读原文，核对三项判断' : pair.length ? '查看本步两组原文' : '查看当前案例原文'}</summary>
    ${available.map((item, i) => `<div class="raw-links"><strong>${policyName(item)}</strong>
      ${evidenceButtons(item, practice ? { phase, stepLabel: demandActions[phase]?.[0] } : { recordKind: 'policy' }, ['jsonl'])}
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
    ${pair.length === 2 ? renderDemandPagemapPanel(sample, { pairSamples: readings, pairLabels: ['禁用大页建议', '使用大页建议'], caseRecord: pair[0], peerCaseRecord: pair[1], findings: state.report?.diagnosis?.findings }) : (sample ? renderDemandPagemapPanel(sample, { caseRecord: c, findings: state.report?.diagnosis?.findings }) : '')}
    ${process && sample ? demandProcessPanel() : ''}
    ${demandTimeline(c, pair, phase)}
    ${demandRepeatReview(rounds, phase, c.parameters)}
    ${baseline ? `<p class="detail-copy"><a href="${esc(baseline.href)}">返回原版 malloc 实验</a></p>` : ''}
  </section>`;
}

function demandStepReadings(sample, previous, controlled = false) {
  const prevReady = previous && previous.phase !== 'before_alloc';
  const sizeVal = demandMeasurement(sample, 'size_kib');
  const rssVal = demandMeasurement(sample, 'rss_kib');
  const prevRss = prevReady ? demandMeasurement(previous, 'rss_kib') : null;
  const rssDelta = rssVal !== null && prevRss !== null ? rssVal - prevRss : null;

  let sizeNote = '先划出的虚拟地址范围';
  if (sample.phase === 'allocated' && sample.mapping_present) sizeNote = '虚拟地址已登记（先领门牌号）';
  if (!sample.mapping_present) sizeNote = '目标映射未建立或已撤销';

  let rssDeltaText = '';
  let rssTone = 'flat';
  let rssChanged = false;
  if (sample.phase === 'allocated' && rssVal !== null) {
    rssDeltaText = rssVal === 0 ? '物理页暂未分配' : '绝大部分尚未驻留';
    rssTone = 'flat';
  } else if (rssDelta !== null && rssDelta !== 0) {
    rssDeltaText = `较上步 ${rssDelta > 0 ? '+' : '−'}${kib(Math.abs(rssDelta))} ${rssDelta > 0 ? '↑' : '↓'}`;
    rssTone = rssDelta > 0 ? 'up' : 'down';
    rssChanged = true;
  } else if (rssDelta === 0 && prevReady) {
    rssDeltaText = '与上步相同';
  }

  const hugeVal = demandMeasurement(sample, 'huge_kib');
  const prevHuge = prevReady ? demandMeasurement(previous, 'huge_kib') : null;
  const hugeDelta = hugeVal !== null && prevHuge !== null ? hugeVal - prevHuge : null;

  const rows = [
    ['目标映射大小', sample.mapping_present ? kib(sizeVal) : '无映射', { primary: true, explain: '程序申请了多大（虚拟空间）', delta: sizeNote, tone: 'flat', changed: sample.phase === 'allocated' || sample.phase === 'freed' }],
    ['目标映射 RSS', kib(rssVal), { primary: true, explain: '实际用了多少物理内存', delta: rssDeltaText, tone: rssTone, changed: rssChanged }]
  ];
  if (sample.mapping_present) {
    rows.push(['匿名大页', kib(hugeVal), hugeDelta > 0 ? { delta: `较上步 +${kib(hugeDelta)} ↑`, tone: 'up', changed: true } : undefined]);
  }
  if (sample.phase.startsWith('write_')) {
    const current = demandMeasurement(sample, 'count');
    const prior = demandMeasurement(previous, 'count');
    const written = Number.isSafeInteger(current) && Number.isSafeInteger(prior) && current >= prior
      ? (current - prior).toLocaleString('zh-CN') + ' 个' : '—';
    rows.push(['本步写入位置', written, { delta: '触发按需调页的写动作', tone: 'up', changed: true }]);
  }
  const faults = demandMeasurement(sample, 'action_minor');
  const faultChanged = Number.isFinite(faults) && faults > 0 && sample.phase !== 'freed';
  rows.push([
    '本步进程次缺页',
    faults === null ? '—' : faults.toLocaleString('zh-CN') + ' 次',
    faultChanged ? { delta: '刚新增缺页分配', tone: 'up', changed: true } : undefined
  ]);
  if (controlled) return rows;
  return rows;
}

function renderDemandVisualBar(sample) {
  if (!sample || sample.phase === 'before_alloc') return '';
  if (!sample.mapping_present || !Number.isFinite(sample.size_kib) || sample.size_kib <= 0) {
    if (sample.phase === 'freed') {
      return `<div class="demand-visual-bar is-freed" role="note" aria-label="虚拟空间与物理占用对照">
        <div class="dvb-head"><strong>虚拟空间 vs 物理内存图解</strong><span>目标映射已释放归零</span></div>
        <div class="dvb-track is-empty"><span class="dvb-empty-note">free 已通过 munmap 撤销该段映射</span></div>
      </div>`;
    }
    return '';
  }
  if (!Number.isFinite(sample.rss_kib)) return '';
  const rss = Math.max(0, sample.rss_kib);
  const huge = Number.isFinite(sample.huge_kib) ? Math.max(0, sample.huge_kib) : 0;
  const pctRaw = (rss / sample.size_kib) * 100;
  const pctClamped = Math.max(0, Math.min(100, pctRaw));
  const pctLabel = pctRaw === 0 ? '0%' : pctRaw < 0.1 ? '< 0.1%' : pctRaw.toFixed(1).replace(/\.0$/, '') + '%';
  const fillWidth = rss > 0 ? Math.max(1.5, pctClamped) : 0;
  const hugePct = rss > 0 && huge > 0 ? Math.min(fillWidth, Math.max(0, (huge / sample.size_kib) * 100)) : 0;
  const cells = Array.from({ length: 16 }, (_, idx) => {
    const threshold = (idx + 0.5) / 16 * 100;
    const cls = pctClamped >= threshold ? (huge > 0 ? 'is-huge-cell' : 'is-rss-cell') : '';
    return `<span class="dvb-cell ${cls}"></span>`;
  }).join('');
  return `<div class="demand-visual-bar" role="note" aria-label="虚拟空间与实际物理驻留图解">
    <div class="dvb-head">
      <strong>虚拟空间（先划地盘）vs 物理内存（实际住人）</strong>
      <span>已驻留 <b>${esc(kib(rss))}</b> / 虚拟区间 ${esc(kib(sample.size_kib))}（${esc(pctLabel)}${huge > 0 ? ` · 含透明大页 ${esc(kib(huge))}` : ''}）</span>
    </div>
    <div class="dvb-track" aria-hidden="true">
      <div class="dvb-fill" style="width:${fillWidth}%"></div>
      ${hugePct > 0 ? `<div class="dvb-fill-huge" style="width:${hugePct}%"></div>` : ''}
      <div class="dvb-grid">${cells}</div>
    </div>
    <div class="dvb-legend">
      <span><i class="swatch-virtual"></i>未分配物理页的虚拟空格（暂不占内存条）</span>
      <span><i class="swatch-rss"></i>已驻留物理内存${huge > 0 ? '（含 2 MiB 透明大页）' : ''}</span>
    </div>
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
      <strong>栈空间水位 vs RLIMIT_STACK 红线（${esc(kib(limitKib))}）</strong>
      <span>${hitLimit
        ? `最后一次采样 ${esc(kib(sizeKib))} → 继续递归撞穿红线（SIGSEGV 终止）`
        : `当前栈映射 ${esc(kib(sizeKib))}（物理 RSS ${esc(kib(rssKib))}）`}</span>
    </div>
    <div class="stack-track" aria-hidden="true">
      <div class="stack-mapped" style="width:${ratio}%"></div>
      ${hasRss ? `<div class="stack-rss" style="width:${rssRatio}%"></div>` : ''}
      <span class="stack-redline" title="栈上限红线 ${esc(kib(limitKib))}">红线 ${esc(kib(limitKib))}</span>
    </div>
  </div>`;
}

const trackedDemandPages = new Map();

function renderDemandPageTrackerBody(samples, activePhase, trackKey) {
  const phaseSamples = [
    ['allocated', '申请后'],
    ['write_quarter', '写到 ¼'],
    ['write_half', '写到 ½'],
    ['write_all', '写完']
  ].map(([phase, label]) => {
    const pagemap = normalizePagemap(samples.find(sample => sample.phase === phase));
    const entries = pagemap?.status === 'available'
      ? pagemap.entries.map(entry => ({ ...entry, address: parseHexBigInt(entry.vaddr) }))
      : [];
    return { phase, label, entries };
  });
  const baseEntries = phaseSamples.find(({ entries }) => entries.some(entry => entry.address !== null))
    ?.entries.filter(entry => entry.address !== null);
  if (!baseEntries?.length) return '';

  const matchPage = (entries, page) => entries.find(entry =>
    entry.page_index === page.page_index && entry.address === page.address);
  const savedIndex = trackedDemandPages.get(trackKey);
  const savedPage = baseEntries.find(entry => entry.page_index === savedIndex);
  const selected = savedPage || baseEntries.find(entry => !entry.present && phaseSamples.some(({ entries }) =>
    matchPage(entries, entry)?.present
  )) || baseEntries[0];
  trackedDemandPages.set(trackKey, selected.page_index);

  const pageLabel = entry => {
    const fallback = `第 ${entry.page_index} 页`;
    return entry.label === fallback ? fallback : `#${entry.page_index} ${entry.label}`;
  };
  const revealedThrough = activePhase === 'freed' ? phaseSamples.length - 1
    : phaseSamples.findIndex(item => item.phase === activePhase);
  const humanPageName = entry => `第 ${entry.page_index + 1} 页（编号 #${entry.page_index}）`;
  const activeIdx = phaseSamples.findIndex(item => item.phase === activePhase);
  const currentSample = activeIdx >= 0 ? phaseSamples[activeIdx] : null;
  const currentEntry = currentSample ? matchPage(currentSample.entries, selected) : null;
  const prevSample = activeIdx > 0 ? phaseSamples[activeIdx - 1] : null;
  const prevEntry = prevSample ? matchPage(prevSample.entries, selected) : null;
  const allocEntry = phaseSamples[0] ? matchPage(phaseSamples[0].entries, selected) : null;
  const freedSample = samples.find(sample => sample.phase === 'freed');

  let spotlightHtml = '';
  if (currentEntry) {
    const isNowPresent = currentEntry.present;
    const justFlipped = prevEntry?.present === false && isNowPresent;
    const firstWrite = prevEntry?.expected_written === false && currentEntry.expected_written === true;
    const allocStateText = allocEntry
      ? (allocEntry.present ? '刚申请时已提前驻留' : '刚申请时：还没驻留 (P=0)')
      : '刚申请时未采到';
    let actionBadge = '本轮没有记录这页的写入范围。';
    if (activePhase === 'allocated') {
      actionBadge = '申请完成，实验的写入循环还没开始。';
    } else if (firstWrite) {
      const letter = {write_quarter: 'A', write_half: 'B', write_all: 'C'}[activePhase];
      actionBadge = `这一步第一次写到这页，写入字符 ${letter}。`;
    } else if (currentEntry.expected_written === false) {
      actionBadge = '写入循环还没走到这页。';
    } else if (currentEntry.expected_written === true) {
      actionBadge = prevEntry?.expected_written === true
        ? '前面的步骤已经写过这页，这一步继续往后写。'
        : '到这一步，写入范围已经包含这页。';
    }
    const cardStateCls = isNowPresent ? (justFlipped ? 'is-present is-flipped' : 'is-present') : 'is-absent';
    const statusHeadline = isNowPresent ? '已经驻留物理内存' : currentEntry.swapped ? '这页已经换出' : '还没驻留物理内存';
    const statusSub = justFlipped
      ? '上一步 Present 为 0，这一步变成了 1。'
      : isNowPresent
        ? (currentEntry.pfn ? `Present = 1 · 对应物理页帧 ${formatHex(currentEntry.pfn)}` : 'Present = 1 · 物理页已映射')
        : currentEntry.swapped ? 'Present = 0 · Swapped = 1' : 'Present = 0 · 采样时未驻留';
    const coachHint = activePhase === 'allocated'
      ? '记住上面的虚拟地址。点“写到 ¼”，看看同一页发生了什么。'
      : '沿下面的时间线看，这页什么时候开始驻留？程序又是在哪一步第一次写到它？';

    spotlightHtml = `<div class="tracker-spotlight" aria-live="polite">
      <div class="spot-title-row">
        <span class="spot-page-tag">${esc(humanPageName(selected))}${selected.label && selected.label !== `第 ${selected.page_index + 1} 页` ? ` · ${esc(selected.label)}` : ''}</span>
        <code class="spot-vaddr">虚拟地址 ${esc(formatHex(selected.vaddr))}</code>
      </div>
      <div class="spot-flow">
        <div class="spot-origin">
          <small>起点参考</small>
          <span>${esc(allocStateText)}</span>
        </div>
        <div class="spot-action${firstWrite ? ' is-action-lit' : ''}">
          <small>当前程序动作</small>
          <strong>${esc(actionBadge)}</strong>
        </div>
        <div class="spot-card ${cardStateCls}">
          ${justFlipped ? '<span class="spot-flip-badge">本步刚驻留 0→1</span>' : ''}
          <strong>${isNowPresent ? '✅ ' : '⏳ '}${esc(statusHeadline)}</strong>
          <span>${esc(statusSub)}</span>
        </div>
      </div>
      <p class="spot-coach">${esc(coachHint)}</p>
    </div>`;
  } else if (activePhase === 'freed') {
    const allocStateText = allocEntry
      ? (allocEntry.present ? '刚申请时已提前驻留' : '刚申请时：还没驻留 (P=0)')
      : '刚申请时未采到';
    const stillMapped = freedSample?.mapping_present === true;
    spotlightHtml = `<div class="tracker-spotlight" aria-live="polite">
      <div class="spot-title-row">
        <span class="spot-page-tag">${esc(humanPageName(selected))}${selected.label && selected.label !== `第 ${selected.page_index + 1} 页` ? ` · ${esc(selected.label)}` : ''}</span>
        <code class="spot-vaddr">原虚拟地址 ${esc(formatHex(selected.vaddr))}</code>
      </div>
      <div class="spot-flow">
        <div class="spot-origin">
          <small>起点参考</small>
          <span>${esc(allocStateText)}</span>
        </div>
        <div class="spot-action is-action-lit">
          <small>当前程序动作</small>
          <strong>free(p) 释放整块 512 MiB</strong>
        </div>
        <div class="spot-card ${stillMapped ? 'is-present' : 'is-absent'}">
          <strong>${stillMapped ? '映射仍保留' : '🧹 映射已撤销'}</strong>
          <span>${stillMapped ? '当前快照显示该地址所在映射仍在' : '虚拟区间已通过 munmap 回收，原页不再可访问'}</span>
        </div>
      </div>
      <p class="spot-coach">至此你已看完整张页从「申请未驻留 → 写入后驻留 → 释放撤销」的全程生命周期。</p>
    </div>`;
  }

  const timelineHtml = phaseSamples.map(({ phase, label, entries }, index) => {
    const revealed = index <= revealedThrough;
    const entry = revealed ? matchPage(entries, selected) : null;
    const isNow = phase === activePhase;
    let stateText = revealed ? '该地址无采样' : '进入这一步后查看';
    let stateClass = '';
    let plainBadge = revealed ? '未采样' : '待揭晓';
    if (entry?.present) {
      stateText = entry.pfn ? `Present = 1 · PFN ${formatHex(entry.pfn)}` : 'Present = 1 · PFN 不可见';
      stateClass = ' is-present';
      plainBadge = '已住进物理页';
    } else if (entry) {
      stateText = entry.swapped ? 'Present = 0 · 已换出（Swapped = 1）' : 'Present = 0 · 采样时未驻留';
      stateClass = ' is-absent';
      plainBadge = entry.swapped ? '已经换出' : '尚未驻留';
    }
    const written = entry?.expected_written;
    return `<div class="tracker-stage${stateClass}${isNow ? ' is-now' : ''}"${isNow ? ' aria-current="step"' : ''}>
      <span class="tracker-stage-name">${esc(label)}${isNow ? '（当前）' : ''}</span>
      <strong class="tracker-stage-state">${esc(stateText)}</strong>
      ${typeof written === 'boolean' ? `<span class="tracker-stage-write">${written ? '已包含实验写入位置' : '未包含实验写入位置'}</span>` : ''}
      <span class="tracker-stage-plain">${esc(plainBadge)}</span>
    </div>`;
  }).join('');

  const pageTip = entry => entry.page_index === 1
    ? '第 2 页（0 起算索引 #1）：用来观察“刚申请未驻留 → 写入后驻留”的标准示范页'
    : `第 ${entry.page_index + 1} 页（0 起算索引 #${entry.page_index}）：${entry.label}`;

  const primaryIds = [1, 0, 32768];
  const primaryEntries = primaryIds.map(id => baseEntries.find(e => e.page_index === id)).filter(Boolean);
  const secondaryEntries = baseEntries.filter(e => !primaryIds.includes(e.page_index));
  const renderPickBtn = (entry, extraCls = '') => `<button type="button" class="tracker-pick${extraCls ? ' ' + extraCls : ''}" data-track-page="${esc(entry.page_index)}" aria-pressed="${entry === selected}" title="${esc(pageTip(entry))}">${esc(pageLabel(entry))}</button>`;

  return `<div class="tracker-head">
      <strong>跟踪同一虚拟页的驻留状态</strong>
      <span class="tracker-sub">先看第 2 页（#1），切换步骤时留意同一地址的驻留位。</span>
      <div class="tracker-legend" aria-label="页标签图例">
        <span><code>#数字</code> 0 起算页号（如 #1 = 第 2 页）</span>
        <span><code>Present</code> 表示采样时是否驻留（0 未驻留，1 已驻留）</span>
        <span><code>PFN</code> 物理页框编号</span>
        <span><code>A/B/C 段</code> 分批写入的前 ¼ / 中 ¼ / 后 ½</span>
      </div>
    </div>
    ${spotlightHtml}
    <p class="tracker-selected-info">当前抽样页 <strong>${esc(pageLabel(selected))}</strong>（虚拟地址 <code>${esc(formatHex(selected.vaddr))}</code>）的四个时刻对照：</p>
    <div class="tracker-timeline">${timelineHtml}</div>
    <div class="tracker-switch-wrap">
      <div class="tracker-picks-group">
        <span class="tracker-switch-note">推荐先看这几页（#1 标准按需、#0 申请即驻留、#32768 B 段首）：</span>
        <div class="tracker-picks" role="group" aria-label="推荐优先对比的抽样页">
          ${(primaryEntries.length ? primaryEntries : baseEntries).map(entry => renderPickBtn(entry)).join('')}
        </div>
      </div>
      ${primaryEntries.length && secondaryEntries.length ? `<div class="tracker-picks-group is-secondary">
        <span class="tracker-switch-note">其余分段边界页：</span>
        <div class="tracker-picks" role="group" aria-label="选择其他分段边界抽样页">
          ${secondaryEntries.map(entry => renderPickBtn(entry, 'is-subtle')).join('')}
        </div>
      </div>` : ''}
    </div>`;
}

function renderDemandPageTracker(samples, activePhase, trackKey) {
  const body = renderDemandPageTrackerBody(samples, activePhase, trackKey);
  if (!body) return '';
  return `<section class="page-tracker" id="demand-page-tracker" aria-label="选一页跟踪按需调页">${body}</section>`;
}

function demandStepTakeaway(sample, previous, tracksPages) {
  const rss = demandMeasurement(sample, 'rss_kib');
  const priorRss = demandMeasurement(previous, 'rss_kib');
  const mapping = demandMeasurement(sample, 'size_kib');
  const huge = demandMeasurement(sample, 'huge_kib');
  let writeResult = rss === null ? '这一阶段缺少目标映射的 RSS 读数。' : `这一阶段目标映射 RSS 为 ${kib(rss)}。`;
  if (rss !== null && priorRss !== null) {
    const delta = rss - priorRss;
    writeResult += delta === 0
      ? '与上一步相同。'
      : `较上一步${delta > 0 ? '增加' : '减少'} ${kib(Math.abs(delta))}。`;
  }
  if (huge > 0) writeResult += `其中 ${kib(huge)} 来自匿名大页。`;
  const takeaways = {
    before_alloc: ['目标块尚未申请。整进程 RSS 可以作为后续对照的基准。', '下一步先猜：刚申请后，映射大小和实际驻留量会相等吗？'],
    allocated: [mapping === null || rss === null
      ? '这一阶段缺少目标映射的大小或 RSS 读数。'
      : `指针所在映射大小为 ${kib(mapping)}，本次采样的 RSS 为 ${kib(rss)}。`,
    tracksPages ? '下一步先猜：选一页，写完 A 段后它的 Present 会变吗？' : '下一步先猜：写完 A 段后，两种大页条件的驻留量会一样吗？'],
    write_quarter: [writeResult, tracksPages ? '下一步先猜：写到一半时，你选的页会驻留吗？' : '下一步先猜：继续写 B 段后，匿名大页会增加多少？'],
    write_half: [writeResult, '下一步先猜：写完 C 段后，整段 RSS 会等于映射大小吗？'],
    write_all: [writeResult, '下一步先猜：释放后，旧地址还能在映射表里找到吗？'],
    freed: [sample?.mapping_present === true ? '释放后，旧地址仍落在一段映射内。'
      : sample?.mapping_present === false ? '释放后，本轮 smaps 查不到旧地址所在的映射。'
        : '释放后的映射状态未记录。', '接着想一想：两个进程能共用同一张已驻留的页吗？']
  };
  return renderStepTakeaway(...(takeaways[sample?.phase] || []));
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
  const title = demand ? '申请 512 MiB，什么时候用上物理页？' : '递归到哪一步，栈会撑不住？';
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
    ${switchTab('① 512 MiB 按需调页', demand && !controlled, demand && !controlled ? state.selected : firstDemand, 'demand512')}
    ${switchTab('② 栈增长与溢出', !demand, !demand ? state.selected : firstStack, 'stack')}
    <span class="conditions-divider" aria-hidden="true"></span>
    <span class="conditions-label is-secondary">进阶对照</span>
    ${switchTab('大页开关对照', regularThp, regularThp ? state.selected : firstRegularThp, 'demand512-thp')}
    ${switchTab('进程禁用反例', processThp, processThp ? state.selected : firstProcessThp, 'demand512-thp-disable')}
  </div>`;
  const controlledSelector = controlled ? `<label class="replay-picker">回放记录 <select id="case-select">${cases.map((item, i) => {
    if (item.suite !== 'demand512' || !item.parameters.thp_advice) return '';
    const label = item.parameters.thp_advice === 'on' ? '使用大页建议' : '禁用大页建议';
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
  const stackBadge = !demand && outcome
    ? (outcome.signal
        ? `<span class="status-badge is-danger">终止信号 ${esc(outcome.signal)}${outcome.signal === 11 ? ' · SIGSEGV 栈溢出' : ''}</span>`
        : `<span class="status-badge is-ok">正常退出 · 退出码 ${esc(outcome.exit_code ?? 0)}</span>`)
    : '';
  const reading = !step ? '' : demand ? ['allocated','write_quarter','write_all'].map((p,i) =>
    ['申请后','写到 ¼','写完'][i] + ' RSS ' + kib(samples.find(s => s.phase === p)?.rss_kib)).join('，')
    : `栈上限 ${kib(c.parameters.limit_kib)}，最后采到第 ${samples.at(-1)?.count ?? '—'} 层，${outcome?.signal ? '终止信号 ' + outcome.signal : '退出码 ' + (outcome?.exit_code ?? '未记录')}`;
  const next = demand ? '<a class="btn-link primary" href="/#topic=baseline">继续 COW · 看共享页何时复制 →</a>' : '<a class="btn-link primary" href="/lesson">记下实验结果 →</a>';
  const original = demand && !controlled && last ? '<details class="secondary-fold" id="original-demand"><summary>看课内原程序五次 ps 的整进程读数</summary><div id="demand-original-ps"></div></details>' : '';
  const targetEnv = runTargetLabel();
  const runHint = demand
    ? `将在${targetEnv}实跑 1 次 512 MiB 按需调页（约数秒至十余秒）；如果一直停在这一步，跑完会自动切到新记录并与本次对照`
    : `将在${targetEnv}实跑 1 轮各栈限额递归实验（约数秒）；如果一直停在这一步，跑完会自动切到新记录并保留当前限额对照`;
  const trackKey = `${state.id || ''}::${c.id}`;
  const pageTrackerHtml = demand && !controlled ? renderDemandPageTracker(samples, sample?.phase || '', trackKey) : '';
  const demandPrompts = {
    before_alloc: ['申请 512 MiB 前，目标映射存在吗？', '展开 C 代码摘要，找到申请前的采样点。'],
    allocated: ['刚申请后，指针所在映射有多少内存驻留？', pageTrackerHtml ? '对比映射大小与 RSS，再看看各抽样页的 Present 是否一致。' : '对比映射大小与 RSS，再核对匿名大页读数。'],
    write_quarter: ['写完 A 段后，目标映射 RSS 变化了多少？', pageTrackerHtml ? '找一张 Present 发生变化的抽样页，再看看有没有未写入却已驻留的页。' : '对照申请后和写入后的 RSS 与匿名大页读数。'],
    write_half: ['写入范围从前 ¼ 扩展到前 ½，RSS 变化了多少？', '对照上一步读数，并观察匿名大页是否影响结果。'],
    write_all: ['写完预定位置后，RSS 与目标映射大小各是多少？', pageTrackerHtml ? '用本步 smaps 读数核对两者，再查看抽样页状态。' : '用本步 smaps 读数核对两者，再看其中多少来自匿名大页。'],
    freed: ['释放后，旧地址所在的映射还在吗？', '对照 3.2 的小堆块实验，查本步 smaps 中的旧地址。']
  };
  const stackPrompts = [
    ['程序给栈画了大小上限，还没开始递归前，Linux 会把整个上限一次性配满物理页吗？', '点开下方 C 源码条确认 setrlimit，再看栈映射大小和 RSS 的起点。'],
    ['每往下递归一层就压入一个局部数组并写入，栈映射会怎么跟着长高？', '对比递归前后的栈映射大小和 RSS，留意当前采样抓到的是第几层。'],
    ['递归深度冲破栈上限那一刻，程序是报错返回，还是被内核当场发信号击毙？', '千万分清两个数：日志最后抓到的“采样层数”，和 wait4 拿到的“真正死因 SIGSEGV (11)”！']
  ];
  const promptHtml = demand
    ? renderStepPrompt(...(demandPrompts[sample?.phase] || []))
    : renderStepPrompt(...(stackPrompts[state.phase] || []));
  const codeTrace = buildCodeTrace(
    demand ? (controlled ? 'demand512-thp' : 'demand512') : 'stack',
    demand ? (sample?.phase || 'before_alloc') : state.phase,
    demand
      ? { thpAdvice: c.parameters.thp_advice, processThp: c.parameters.process_thp }
      : { limitKib: c.parameters.limit_kib, frameBytes: c.data?.condition?.frame_bytes }
  );
  const stackTakeaways = [
    ['程序用 setrlimit 给栈画了红线，但递归还没开始，栈只占了很小一块初始物理页。', '点下一步：进入深层递归，看栈映射怎样随着局部数组不断向下扩张。'],
    ['每次递归压入新栈帧并写入，只要没超过 RLIMIT_STACK 红线，Linux 就会通过缺页自动帮栈扩容。', '点下一步：看看递归最终是平安返回，还是撞穿红线触发 SIGSEGV！'],
    [outcome?.signal
      ? '栈一旦越过上限，Linux 立刻拒绝扩容并发出 11 号信号 SIGSEGV 终止进程——别把“崩溃前最后采到的层数”误当成死因，真正铁证是 wait4 的信号！'
      : '在当前栈限额下递归没有越界，程序平安返回退出码 0；切换上方更小的栈上限，立刻对照栈溢出！',
    '可以去笔记页记下你的 3.3 结论，或从侧栏进入第 3 站（COW 写时复制）看父子进程怎样共享物理页！']
  ];
  const takeawayHtml = demand
    ? demandStepTakeaway(sample, samples[state.phase - 1], Boolean(pageTrackerHtml))
    : renderStepTakeaway(...(stackTakeaways[state.phase] || []));
  const codePanel = renderCodeTracePanel(codeTrace);

  const briefHtml = renderOriginalLabBrief(
    demand ? (controlled ? 'demand512-thp' : 'demand512') : 'stack',
    demand
      ? { thpAdvice: c.parameters.thp_advice, processThp: c.parameters.process_thp }
      : { limitKib: c.parameters.limit_kib, frameBytes: c.data?.condition?.frame_bytes }
  );

  const prevSample = state.phase > 0 ? samples[state.phase - 1] : null;
  const stackSizeDiff = !demand && sample && prevSample ? sample.size_kib - prevSample.size_kib : 0;
  const stackRssDiff = !demand && sample && prevSample ? sample.rss_kib - prevSample.rss_kib : 0;
  const stackReadingItems = !demand && sample ? [
    ['目标映射大小', kib(sample.size_kib), stackSizeDiff ? { primary: true, explain: '栈虚拟区间当前范围', delta: `较上步 +${kib(stackSizeDiff)} ↑`, tone: 'up', changed: true } : { primary: true, explain: '栈虚拟区间当前范围' }],
    ['目标映射 RSS', kib(sample.rss_kib), stackRssDiff ? { primary: true, explain: '栈实际驻留物理内存', delta: `较上步 +${kib(stackRssDiff)} ↑`, tone: 'up', changed: true } : { primary: true, explain: '栈实际驻留物理内存' }]
  ] : [];

  const demandWatchMap = {
    before_alloc: '记下申请前进程总 RSS 基线',
    allocated: '虚拟范围已达 512 MiB，但物理 RSS 几乎为 0',
    write_quarter: '对照本步的写入范围、目标映射 RSS 和所选页的驻留位',
    write_half: '继续写前 ½，观察物理 RSS 与缺页增量变化',
    write_all: '全部写入位置触碰完毕，对照虚拟大小与实际 RSS',
    freed: '释放后映射撤销，虚拟空间与驻留清零'
  };
  const stackWatchMap = [
    '设好 RLIMIT_STACK 上限，只分少量初始栈页',
    '每层递归压栈写局部数组，栈映射与物理 RSS 一起涨',
    outcome?.signal === 11 ? '撞穿栈上限红线 → 内核发出 SIGSEGV (11) 终止进程' : '未越过上限，顺利返回退出码 0'
  ];
  const syncBanner = renderActionSyncBanner(
    codeTrace,
    demand ? (demandWatchMap[sample?.phase] || '') : (stackWatchMap[state.phase] || ''),
    demand ? (sample?.phase?.startsWith('write_') || sample?.phase === 'allocated') : state.phase > 0
  );
  const demandVisualHtml = demand ? renderDemandVisualBar(sample) : renderStackVisualBar(sample, c.parameters.limit_kib, outcome, last);
  const trackerPreHint = demand && !controlled && sample?.phase === 'before_alloc' && samples.some(s => normalizePagemap(s)?.entries?.length)
    ? '<p class="tracker-preview-note"><strong>第 2 页（#1）跟踪卡片待就位：</strong>下一步调用 <code>malloc(512 MiB)</code> 拿到虚拟区间后，下方会出现单页驻留跟踪卡。</p>'
    : '';

  $('#content').innerHTML = `<section class="seq-reading focused-lesson${demand ? ' demand-reading' : ''}"><header class="focus-intro"><small class="question-kicker">实验 3.3 · ${processThp ? '512 MiB 进程级大页对照' : controlled ? '512 MiB 透明大页对照' : demand ? '按需调页' : '栈增长与溢出'} · ${replayOriginLabel(state.report)}</small><h1>${title}</h1>
    ${state.phase === 0 ? `<p>${demand ? '先猜一猜：刚拿到 512 MiB 虚拟地址时，物理内存（RSS）到底涨没涨？接着每写一段，看内核怎样按需分物理页。' : '跟着递归一层层往下钻，看栈怎么自动扩张，直到撞穿上限触发 SIGSEGV！'}</p>` : ''}
    ${briefHtml}</header>
    ${modeSwitcher}${stackConditions}${steps.length ? stepNavigation(steps.map(s => s.title), state.phase, 'data-course-step') : ''}
    <section class="seq-panel" id="sequence-result"><div class="panel-title-row"><h2 id="memory-heading">${esc(step?.title || '缺少采样')}</h2>${last ? stackBadge : ''}${controlledSelector}</div>
    ${promptHtml}
    ${syncBanner}
    ${codePanel}
    ${sample && sample.phase !== 'before_alloc' ? sampleReadings(demand
      ? demandStepReadings(sample, samples[state.phase - 1], controlled)
      : stackReadingItems) : ''}
    ${demandVisualHtml}
    ${trackerPreHint}
    ${pageTrackerHtml}
    ${step ? `<details class="secondary-fold mechanism-fold"><summary>展开机制文字讲解（程序动作 / 内核处理 / 实测）</summary>${stepExplanation(step.program, step.kernel, step.result)}</details>` : missingReading()}
    ${demand && !controlled && sample
      ? (pageTrackerHtml
        ? `<details class="secondary-fold pagemap-fold" id="demand-pagemap-fold"><summary>进阶核验：查看全部 ${sample.pagemap?.sampled_count || 8} 个抽样页的 PFN 与 64 位页表项明细</summary>${renderDemandPagemapPanel(sample, { caseRecord: c, findings: state.report?.diagnosis?.findings })}</details>`
        : renderDemandPagemapPanel(sample, { caseRecord: c, findings: state.report?.diagnosis?.findings }))
      : ''}
    ${step ? `<details class="secondary-fold"><summary>${demand ? '找出本步实际驻留了多少内存' : '核对栈大小和进程结束原因'}</summary>
      <p class="raw-guide">${demand ? '可点下方按钮查看 <code>smaps</code>（Size / Rss / AnonHugePages）与 <code>pagemap</code>（Present 位）。' : '可点下方按钮查看 <code>[stack]</code> 映射大小与退出状态。'}</p>
      <div class="raw-links">${evidenceButtons(c, {...rawOpts, labels: demand
        ? {smaps: '找映射大小和 RSS（smaps）', pagemap: '查抽样页的 Present（pagemap）', jsonl: '核对本步采样读数（JSONL）'}
        : {smaps: '查栈映射（smaps）', jsonl: '查栈上限或退出状态（JSONL）'}}, ['jsonl','smaps','pagemap','kernel'])}</div></details>` : ''}
    ${step && c.validation?.status !== 'passed' ? `<p class="integrity-warning">本次实测与预期有差异。<a href="/#${new URLSearchParams({run:state.id,topic:'evidence'})}">查看核对结果</a></p>` : ''}
    ${original}${demand && sample ? `<div class="lesson-note-action"><a class="note-inline-link" href="${esc(worksheetHref(c, sample))}">去 3.3 课程思考题与 C 编程练习页 →</a></div>` : ''}
    ${!controlled && (last || !step) ? lessonPractice(c.suite, demand ? '再跑一次，比较驻留量' : '复做不同栈上限的对照', reading, '', runHint) : ''}
    ${takeawayHtml}
    ${demand && last ? '<p><a href="/labs/3.3?replay=stack">选做：看栈增长与溢出</a></p>' : ''}
    ${step ? stepControls(state.phase, steps.length, next) : ''}</section>
    ${demand && (controlled || last) ? demandPolicyPanel(c, sample, rounds, practice) : ''}
    </section>`;
  if (pageTrackerHtml) {
    const trackerHost = $('#demand-page-tracker');
    trackerHost?.addEventListener('click', event => {
      const btn = event.target.closest('[data-track-page]');
      if (!btn) return;
      trackedDemandPages.set(trackKey, Number(btn.dataset.trackPage));
      trackerHost.innerHTML = renderDemandPageTrackerBody(samples, sample?.phase || '', trackKey);
      trackerHost.querySelector?.('[aria-pressed="true"]')?.focus?.({ preventScroll: true });
    });
  }
  if (controlled) {
    bindDemandTimeline();
    bindDemandEvidencePractice(practice, c, sample?.phase);
    bindDemandProcessPanel(c.parameters, sample?.phase);
  }
  const inlinePsTarget = $('.brief-original-ps');
  if (inlinePsTarget) loadOriginalPs(inlinePsTarget);
  if (original) loadOriginalPs($('#demand-original-ps'));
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
