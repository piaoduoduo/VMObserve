import { esc, kib } from './ui.js';

let codeTraceExpanded = false;

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('toggle', event => {
    const target = event.target;
    if (target?.classList?.contains('code-trace-panel')) {
      codeTraceExpanded = Boolean(target.open);
    }
  }, true);
}

/**
 * 读取/设置折叠源码面板的跨步骤展开状态（学生主动展开后，翻步保持展开）。
 */
export function isCodeTraceOpen() {
  return codeTraceExpanded;
}

export function setCodeTraceOpen(open) {
  codeTraceExpanded = Boolean(open);
}

/**
 * 将十六进制指针统一格式化为 0x... 便于在源码行尾标注实测地址。
 * @param {string|null|undefined} addr
 * @returns {string}
 */
function fmtPtr(addr) {
  if (!addr) return '';
  const clean = String(addr).trim().replace(/^0x/i, '');
  return clean ? '0x' + clean : '';
}

/**
 * 根据行索引与“已执行集合 / 当前执行集合”生成源码行状态。
 * @param {Array<string>} rawLines 精简 C 源码行
 * @param {Array<number>} doneRows 已执行完的 1-based 行号
 * @param {Array<number>} currentRows 当前步骤正在执行的 1-based 行号
 * @param {Record<number, string>} notes 可选行尾实测值注解（1-based 行号 -> 注解）
 */
function markLines(rawLines, doneRows, currentRows, notes = {}) {
  const doneSet = new Set(doneRows);
  const currentSet = new Set(currentRows);
  return rawLines.map((code, idx) => {
    const num = idx + 1;
    const state = currentSet.has(num) ? 'current' : doneSet.has(num) ? 'done' : 'upcoming';
    return { num, code, state, note: notes[num] || '' };
  });
}

/**
 * 为四大核心实验构建与当前步骤严格对齐的精简 C 源码追踪数据（无 DOM 依赖，便于单测）。
 * @param {'sequence'|'demand512'|'demand512-thp'|'stack'|'cow'|'thp'} experiment
 * @param {number|string} stepKey 当前步骤索引或阶段名
 * @param {object} runtime 运行时动态参数（如实测指针、策略、比例、栈上限）
 */
export function buildCodeTrace(experiment, stepKey, runtime = {}) {
  if (experiment === 'sequence') {
    const raw = [
      '/* 课内 3.2：同一进程连续三次 malloc 与释放 */',
      'int main(void) {',
      '  /* ① 申请前：先拍一张初始 /proc/self/smaps */',
      '  void *p1 = malloc(1024);            /* 1 KiB */',
      '  void *p2 = malloc(256 * 1024);      /* 256 KiB */',
      '  void *p3 = malloc(1024 * 1024);     /* 1 MiB */',
      '  free(p1); free(p2); free(p3);',
      '  return 0;',
      '}'
    ];
    const p1 = fmtPtr(runtime.allocations?.[0]);
    const p2 = fmtPtr(runtime.allocations?.[1]);
    const p3 = fmtPtr(runtime.allocations?.[2]);
    const notes = {};
    const step = Number(stepKey) || 0;
    if (step >= 1 && p1) notes[4] = `p1 = ${p1}`;
    if (step >= 2 && p2) notes[5] = `p2 = ${p2}`;
    if (step >= 3 && p3) notes[6] = `p3 = ${p3}`;
    if (step === 4) notes[7] = '释放后用旧地址再查 maps';

    const map = [
      { done: [2], cur: [3], cap: '程序刚起步，一行 malloc 还没调，先把初始堆顶和地址底图记下来。' },
      { done: [2, 3], cur: [4], cap: '要一块 1 KiB 的“小零钱”，看看 glibc 会不会去推高堆顶（brk）。' },
      { done: [2, 3, 4], cur: [5], cap: '胃口涨到 256 KiB！超过堆的胃口阈值，看看它是不是改走 mmap 单开地块。' },
      { done: [2, 3, 4, 5], cur: [6], cap: '再来 1 MiB 大块！盯紧两次 mmap 出来的地址，看它们会不会首尾无缝拼成一整段。' },
      { done: [2, 3, 4, 5, 6], cur: [7], cap: '三块全部 free 还回去——同样是释放，堆里的小块和 mmap 的大块下场可大不一样！' },
      { done: [2, 3, 4, 5, 6, 7], cur: [8], cap: '五次快照齐活！把刚才抓到的指针地址、合并规律和去重 RSS 算式串成完整结论。' }
    ];
    const spec = map[Math.min(Math.max(0, step), map.length - 1)];
    return {
      title: '对应 C 源码（lab3_2/malloc.c 核心）',
      caption: spec.cap,
      lines: markLines(raw, spec.done, spec.cur, notes)
    };
  }

  if (experiment === 'demand512' || experiment === 'demand512-thp') {
    const controlled = experiment === 'demand512-thp';
    const adviceName = runtime.thpAdvice === 'on' ? 'MADV_HUGEPAGE' : 'MADV_NOHUGEPAGE';
    const procLine = runtime.processThp
      ? `prctl(PR_SET_THP_DISABLE, ${runtime.processThp === 'disable' ? '1' : '0'}, 0, 0, 0);`
      : '/* 进程级 THP 开关保持系统默认 */';
    const raw = controlled
      ? [
        '/* 3.3 受控对照：512 MiB 对齐映射 + THP 开关 */',
        procLine,
        '/* mmap 保留区，再用 mprotect 开放对齐后的 512 MiB 区间 p */',
        `madvise(p, 512*MiB, ${adviceName});`,
        '/* 写 A 段：前 1/4（32,768 个位置，每隔 4 KiB 写 1 字节） */',
        'for (i = 0; i < N/4; ++i) p[i * 4096] = \'A\';',
        '/* 写 B 段：累计写到 1/2 */',
        'for (; i < N/2; ++i)      p[i * 4096] = \'B\';',
        '/* 写 C 段：写完剩余 1/2 */',
        'for (; i < N; ++i)        p[i * 4096] = \'C\';',
        'munmap(reservation, reserved_bytes);'
      ]
      : [
        '/* 课内 3.3：申请 512 MiB 后按 4 KiB 分三段写入 */',
        '/* ① 申请前：先拍一次基准快照 */',
        'unsigned char *p = malloc(512UL * 1024 * 1024);',
        '/* ③ 写 A 段：前 1/4（32,768 个位置） */',
        'for (i = 0; i < N/4; ++i) p[i * 4096] = \'A\';',
        '/* ④ 写 B 段：累计写到 1/2（65,536 个位置） */',
        'for (; i < N/2; ++i)      p[i * 4096] = \'B\';',
        '/* ⑤ 写 C 段：写完剩余位置 */',
        'for (; i < N; ++i)        p[i * 4096] = \'C\';',
        'free(p);'
      ];
    const phase = String(stepKey || 'before_alloc');
    const cMap = controlled
      ? {
        before_alloc: { done: [2], cur: [2], cap: '按配置设置进程级 THP 开关，然后记录申请前的基准。' },
        allocated: { done: [2], cur: [3, 4], cap: '开放对齐后的 512 MiB 匿名区间，设置 madvise 建议并采样。' },
        write_quarter: { done: [2, 3, 4], cur: [5, 6], cap: '以 4 KiB 为步长写入前 ¼ 区间，采样目标映射的 RSS 和匿名大页。' },
        write_half: { done: [2, 3, 4, 5, 6], cur: [7, 8], cap: '继续写 B 段，累计覆盖区间的前一半。' },
        write_all: { done: [2, 3, 4, 5, 6, 7, 8], cur: [9, 10], cap: '写完 C 段的预定位置，实际驻留量见本步映射读数。' },
        freed: { done: [2, 3, 4, 5, 6, 7, 8, 9, 10], cur: [11], cap: '调用 munmap 释放整个保留区，随后用原地址核对映射。' }
      }
      : {
        before_alloc: { done: [], cur: [2], cap: '在调用 malloc 之前记录基准快照。' },
        allocated: { done: [2], cur: [3], cap: '调用 malloc 取得 512 MiB 区间，在 A/B/C 写入之前采样。' },
        write_quarter: { done: [2, 3], cur: [4, 5], cap: '往 A 段（前 1/4）每隔 4 KiB 写入一个 \'A\'，在本轮写入结束后采样。' },
        write_half: { done: [2, 3, 4, 5], cur: [6, 7], cap: '继续写 B 段，累计覆盖区间的前一半。' },
        write_all: { done: [2, 3, 4, 5, 6, 7], cur: [8, 9], cap: '累计写过 131,072 个按步长访问的位置，实际驻留量见本步映射读数。' },
        freed: { done: [2, 3, 4, 5, 6, 7, 8, 9], cur: [10], cap: '调用 free 释放块，随后用原地址核对映射。' }
      };
    const spec = cMap[phase] || cMap.before_alloc;
    return {
      title: `C 代码摘要（group3_demand.c · ${controlled ? '透明大页对照' : '按需调页'}）`,
      caption: spec.cap,
      lines: markLines(raw, spec.done, spec.cur)
    };
  }

  if (experiment === 'stack') {
    const limitLabel = runtime.limitKib ? kib(runtime.limitKib) : '上限';
    const frameLabel = runtime.frameBytes ? kib(runtime.frameBytes / 1024) : '局部数组';
    const raw = [
      '/* 3.3 栈增长与溢出对照（group3_stack.c） */',
      `setrlimit(RLIMIT_STACK, &rl); /* 设栈上限 ${limitLabel} */`,
      'void recurse(int depth) {',
      `  volatile char buf[${runtime.frameBytes || 8192}]; /* 每层占 ${frameLabel} */`,
      '  buf[0] = (char)depth;       /* 触碰新栈页 */',
      '  if (depth < target) recurse(depth + 1);',
      '}',
      'wait4(child, &status, 0, NULL); /* 读取退出码/信号 */'
    ];
    const step = Number(stepKey) || 0;
    const map = [
      { done: [], cur: [2], cap: '先用 setrlimit 给栈画好“警戒线”，递归大戏还没开场。' },
      { done: [2, 3], cur: [4, 5, 6], cap: '每往下钻一层就叠一个局部数组并写入，栈就像弹簧一样自动向下伸长。' },
      { done: [2, 3, 4, 5, 6, 7], cur: [8], cap: '父进程通过 wait4 接住最终结局：平安返回退出码，还是撞线吃到 SIGSEGV (11)！' }
    ];
    const spec = map[Math.min(Math.max(0, step), map.length - 1)];
    return {
      title: '对应 C 源码（group3_stack.c 核心）',
      caption: spec.cap,
      lines: markLines(raw, spec.done, spec.cur)
    };
  }

  if (experiment === 'cow') {
    const mib = runtime.mib || 16;
    const frac = runtime.fraction ?? '1/4';
    const role = runtime.role || 'parent';
    const raw = [
      `/* 拓展实验：写时复制 COW（${mib} MiB，改写比例 ${frac}） */`,
      `p = mmap(NULL, ${mib}*MiB, RW, PRIVATE|ANON, -1, 0);`,
      'for (i = 0; i < pages; ++i) sum += p[i * page]; /* page 为系统基础页大小 */',
      'for (i = 0; i < pages; i += 4) p[i * page] = 1; /* 写 1/4 */',
      'for (i = 0; i < pages; ++i)    p[i * page] = 1; /* 写满 */',
      'pid_t child = fork();',
      '/* fork 后未改写：父子先同步各采一次 smaps/pagemap */',
      'if (child == 0) {',
      frac === '0'
        ? '  /* 本组改写比例为 0：子进程保持只读，不写入 */'
        : `  for (i = 0; i < pages; i += cow_stride) p[i * page] = 2; /* 改写 ${frac} */`,
      '}',
      '/* 改写后：父子同步核对 PSS、PFN 与页首校验和 */'
    ];
    const phase = String(stepKey || 'untouched');
    const notes = {};
    if (phase === 'fork_shared') notes[7] = role === 'child' ? '当前视角：子进程' : '当前视角：父进程';
    if (phase.startsWith('child_write')) notes[11] = role === 'child' ? '当前视角：子进程（已改写）' : '当前视角：父进程（未改写）';
    const map = {
      untouched: { done: [], cur: [2], cap: '父进程刚圈出一块私有匿名地盘，还没读写，内存条里还是空的。' },
      read_all: { done: [2], cur: [3], cap: '父进程按基础页步长读取。结合本步 RSS、次缺页和抽样页帧，核对能否观察到共享零页。' },
      write_quarter: { done: [2, 3], cur: [4], cap: '父进程每隔 4 页写 1 个字节，在本步读数里核对驻留量。' },
      write_all: { done: [2, 3, 4], cur: [5], cap: '父进程写到每个基础页的首字节，再采样目标映射的驻留量。' },
      fork_shared: { done: [2, 3, 4, 5], cur: [6, 7], cap: `fork() 刚落地，谁还没动手改写——先从${role === 'child' ? '子' : '父'}进程视角看看父子共享现场。` },
      child_write: { done: [2, 3, 4, 5, 6, 7, 8], cur: [9, 11], cap: `子进程按 ${frac} 改写完毕！当前切到${role === 'child' ? '子' : '父'}进程视角核对分裂与共享。` },
      child_write_quarter: { done: [2, 3, 4, 5, 6, 7, 8], cur: [9, 11], cap: `子进程改写 1/4 完毕！当前切到${role === 'child' ? '子' : '父'}进程视角看哪些页分家了。` }
    };
    const spec = map[phase] || map.untouched;
    return {
      title: '对应 C 源码（memory_probe.c 核心）',
      caption: spec.cap,
      lines: markLines(raw, spec.done, spec.cur, notes)
    };
  }

  // thp（严格对照 work/proj5-round2/thp_probe.c：先预留 PROT_NONE 空间，再算 2 MiB 对齐地址）
  const pattern = runtime.pattern === 'full' ? 'full' : 'sparse';
  const strideExpr = pattern === 'sparse' ? '2 * MiB /* 每大页只写 1 字节 */' : 'page /* 逐系统基础页写 */';
  const raw = [
    '/* 拓展实验：透明大页 THP 双组对照（32 MiB） */',
    'base = mmap(NULL, reserve, PROT_NONE, PRIVATE|ANON, -1, 0); /* 先预留空间 */',
    'p = align_up(base + page, 2*MiB); mprotect(p, 32*MiB, RW);  /* 再算 2MiB 对齐 */',
    'madvise(p, 32*MiB, use_thp ? MADV_HUGEPAGE : MADV_NOHUGEPAGE);',
    '/* ② 写入前：先采一次 smaps，核对 Size 与 RSS */',
    `for (size_t off = 0; off < 32*MiB; off += ${strideExpr})`,
    '  p[off] = 1;',
    '/* ④ 读回求和：验证两种页粒度下程序逻辑完全一致 */',
    'for (off = 0; off < 32*MiB; off += stride) sum += p[off];'
  ];
  const step = Number(stepKey) || 0;
  const map = [
    { done: [], cur: [2, 3, 4], cap: '先预留冗余虚拟空间并算出 2 MiB 对齐的 32 MiB 区间，再只切换 madvise 大页开关！' },
    { done: [2, 3, 4], cur: [5], cap: '动手写入前先拍底照：32 MiB 虚拟地址挂好了，物理内存却几乎是 0。' },
    { done: [2, 3, 4, 5], cur: [6, 7], cap: '两组跑完一模一样的写入循环——立刻见分晓：4 KiB 小页 vs 2 MiB 大页差多少！' },
    { done: [2, 3, 4, 5, 6, 7], cur: [8, 9], cap: '逐个读回算总和：结果分毫不差，说明底层换了大页，程序自己完全无感。' }
  ];
  const spec = map[Math.min(Math.max(0, step), map.length - 1)];
  return {
    title: '对应 C 源码（thp_probe.c 核心）',
    caption: spec.cap,
    lines: markLines(raw, spec.done, spec.cur)
  };
}

/**
 * 渲染可折叠的同屏 C 源码步进高亮卡片（默认折叠并在标题栏预览当前执行行，展开后翻步保持展开）。
 * @param {ReturnType<typeof buildCodeTrace>} trace
 * @param {{ open?: boolean }} [options]
 * @returns {string}
 */
export function renderCodeTracePanel(trace, options = {}) {
  if (!trace?.lines?.length) return '';
  const isOpen = typeof options.open === 'boolean' ? options.open : codeTraceExpanded;
  const activeLines = trace.lines.filter(line => line.state === 'current');
  const previewLine = activeLines.find(line => !line.code.trim().startsWith('/*')) || activeLines[0] || trace.lines[0];
  const previewSnippet = previewLine ? previewLine.code.trim() : '';
  const previewNum = previewLine ? `第 ${previewLine.num} 行` : '';
  const previewNote = previewLine?.note ? `<span class="code-runtime-pill">${esc(previewLine.note)}</span>` : '';
  return `<details class="code-trace-panel"${isOpen ? ' open' : ''} aria-label="${esc(trace.title)}">
    <summary class="code-trace-summary">
      <span class="code-trace-badge">▶ 本步源码</span>
      <span class="code-trace-current-preview">
        <strong>${esc(previewNum)}</strong>
        <code>${esc(previewSnippet)}</code>
        ${previewNote}
      </span>
      <span class="code-trace-toggle">看本步代码上下文</span>
    </summary>
    <div class="code-trace-body">
      <div class="code-trace-head">
        <strong>${esc(trace.title)}</strong>
        <div class="code-trace-legend" aria-hidden="true">
          <span class="leg-done">已执行</span>
          <span class="leg-cur">▶ 本步</span>
          <span class="leg-next">待执行</span>
        </div>
      </div>
      <ol class="code-trace-lines">${trace.lines.map(line =>
        `<li class="trace-line is-${line.state}"${line.state === 'current' ? ' aria-current="step"' : ''}>
          <span class="code-ln">${line.num}</span>
          <code class="code-src">${esc(line.code)}</code>
          ${line.note ? `<span class="code-runtime">${esc(line.note)}</span>` : ''}
        </li>`
      ).join('')}</ol>
      <p class="code-trace-caption">${esc(trace.caption)}</p>
    </div>
  </details>`;
}

/**
 * 渲染首屏同屏可见的“本步执行动作 → 重点观测变化”联动胶囊条（不用展开折叠也能把代码行与内存变化连起来）。
 * @param {ReturnType<typeof buildCodeTrace>} trace
 * @param {string} watchChange 这一步重点发生变化的读数/现象
 * @param {boolean} lit 是否高亮点亮本步执行动作
 * @returns {string}
 */
export function renderActionSyncBanner(trace, watchChange = '', lit = false) {
  if (!trace?.lines?.length) return '';
  const activeLines = trace.lines.filter(line => line.state === 'current');
  const previewLine = activeLines.find(line => !line.code.trim().startsWith('/*')) || activeLines[0];
  if (!previewLine) return '';
  const note = previewLine.note ? ` <span class="action-sync-runtime">${esc(previewLine.note)}</span>` : '';
  return `<div class="action-sync-banner${lit ? ' is-lit' : ''}" role="note" aria-label="本步源码与现象联动">
    <div class="action-sync-code">
      <span class="action-sync-kicker">▶ 正在执行（第 ${previewLine.num} 行）</span>
      <code>${esc(previewLine.code.trim())}</code>${note}
    </div>
    ${watchChange ? `<div class="action-sync-arrow" aria-hidden="true">→</div>
    <div class="action-sync-effect">
      <span class="action-sync-kicker">重点变化</span>
      <strong>${esc(watchChange)}</strong>
    </div>` : ''}
  </div>`;
}

/**
 * 渲染“白纸视角”的本步悬念思考提示条（先猜再看，抓住学生注意力）。
 * @param {string} question 紧扣知识点的反直觉问题
 * @param {string} watchHint 告诉学生接下来重点看哪两个数字或图
 * @returns {string}
 */
export function renderStepPrompt(question, watchHint = '') {
  if (!question) return '';
  return `<div class="step-curiosity" role="note" aria-label="本步先猜一猜">
    <span class="curiosity-tag">本步先猜一猜</span>
    <p class="curiosity-question">${esc(question)}</p>
    ${watchHint ? `<p class="curiosity-watch"><strong>请看</strong> ${esc(watchHint)}</p>` : ''}
  </div>`;
}

/**
 * 渲染极简本步结论条（直给结论，并用轻字附带下一步观察引子）。
 * @param {string} summary 一句话点破本步刚看到的机制现象
 * @param {string} nextHook 下一步观察悬念（如“下一步先猜：……”）
 * @returns {string}
 */
export function renderStepTakeaway(summary, nextHook = '') {
  if (!summary) return '';
  return `<p class="step-takeaway" role="note" aria-label="本步结论"><strong>本步结论：</strong>${esc(summary)}${nextHook ? `<span class="takeaway-next-inline">${esc(nextHook)}</span>` : ''}</p>`;
}

/**
 * 渲染“原实验具体信息”1 行默认折叠面板（把指导书出处、原任务、参考命令、实验参数与思考题直接放在本页内，省去来回查资料）。
 * @param {'sequence'|'demand512'|'demand512-thp'|'stack'|'cow'|'thp'} experiment
 * @param {object} runtime
 * @returns {string}
 */
export function renderOriginalLabBrief(experiment, runtime = {}) {
  if (experiment === 'sequence') {
    return `<details class="original-brief-fold">
      <summary>原实验信息 · 指导书第 10–11 页（原任务、双终端命令与思考题）</summary>
      <div class="original-brief-body">
        <p><strong>原实验任务：</strong>在同一进程依次申请 <code>1 KiB</code>、<code>256 KiB</code>、<code>1 MiB</code>，每次暂停后通过 <code>/proc/$pid/maps</code>（及 <code>smaps</code>）对照指针地址与内存映射，随后全部 <code>free</code> 再核对映射去向。</p>
        <p><strong>原版双终端复做命令：</strong>终端 A 进入 <code>lab3/lab3_2</code> 运行 <code>gcc -O0 -g malloc.c -o malloc &amp;&amp; ./malloc</code>；终端 B 根据打印出的 PID 依次保存 <code>cat "/proc/$pid/maps" &gt; p1.maps / p2.maps / p3.maps / freed.maps</code>（核对 RSS 时加采 <code>/proc/$pid/smaps</code>）。</p>
        <p><strong>核对与思考题：</strong>对每根指针写出 <code>起点 ≤ 指针 &lt; 终点</code>；找出三块内存所在的地址范围——如果两块落在同一段映射里，驻留量（RSS）应当只加一次。</p>
      </div>
    </details>`;
  }
  if (experiment === 'demand512' || experiment === 'demand512-thp' || experiment === 'stack') {
    const isStack = experiment === 'stack';
    const isThpCtrl = experiment === 'demand512-thp';
    const psBlock = !isStack && !isThpCtrl
      ? `<details class="secondary-fold inline-ps-fold"><summary>查看原版 512 MiB 五次 ps 整进程基准记录</summary><div class="brief-original-ps"><p class="muted">正在载入五次 ps 原始输出…</p></div></details>`
      : '';
    return `<details class="original-brief-fold">
      <summary>原实验信息 · 指导书第 11–12 页（原任务、代码位置与思考题）</summary>
      <div class="original-brief-body">
        <p><strong>原实验任务：</strong>① 按需调页（<code>lab3/lab3_3</code>）：先申请 <code>512 MiB</code>，再按页分批写入 A/B/C 三段，对比每次申请和写入后的内存占用；② 栈增长与溢出：通过 <code>setrlimit(RLIMIT_STACK, ...)</code> 改变栈限额运行深层递归，比较正常返回与栈溢出时的终止状态。</p>
        <p><strong>当前模式说明：</strong>${isStack
          ? `递归程序（<code>group3_stack.c</code>）当前设定栈上限 <strong>${kib(runtime.limitKib)}</strong>，每层局部数组 <strong>${kib((runtime.frameBytes || 8192) / 1024)}</strong>，父进程用 <code>wait4</code> 采集退出码或 <code>SIGSEGV (11)</code>。`
          : isThpCtrl
            ? `受控大页对照（<code>group3_demand.c</code>）：将 <code>512 MiB</code> 对齐区间分别以 <code>MADV_NOHUGEPAGE</code> 与 <code>MADV_HUGEPAGE</code>（以及进程级 <code>PR_SET_THP_DISABLE = ${runtime.processThp === 'disable' ? '1' : '0'}</code>）对比写入缺页与大页驻留。`
            : `按需调页回放：依次采样申请前、申请后、写到 1/4、写到 1/2、写完和释放后六个时刻，核对 <code>smaps</code> 映射驻留（RSS）与 <code>pagemap</code> 页表 <code>Present</code> 位。`}</p>
        <p><strong>课内思考题：</strong>第一次访问 512 MiB 内存后程序能继续执行，而递归突破栈边界却会直接终止——请分别用虚拟映射范围、<code>Present</code> 位与内核信号（<code>SIGSEGV</code>）各找一条实测证据解释。</p>
        ${psBlock}
      </div>
    </details>`;
  }
  if (experiment === 'cow') {
    const mib = runtime.mib || 16;
    const frac = runtime.fraction ?? '1/4';
    return `<details class="original-brief-fold">
      <summary>原实验信息 · 拓展实验说明与运行参数（memory_probe.c）</summary>
      <div class="original-brief-body">
        <p><strong>实验背景与目的：</strong>接续课内 3.2/3.3，用 <code>fork()</code> 场景验证 Linux 写时复制（COW）：父进程先写满匿名映射，<code>fork</code> 后父子页表共同指向同一批物理页帧（PFN），子进程改写时触发写保护缺页并按页复制。</p>
        <p><strong>本次运行参数：</strong>映射区大小 <strong>${esc(String(mib))} MiB</strong>（<code>mmap(PROT_READ|PROT_WRITE, MAP_PRIVATE|MAP_ANONYMOUS)</code>），子进程改写比例 <strong>${frac === '0' ? '0（零改写对照）' : esc(String(frac))}</strong>；共采 8 组节点（含父子同步采样与 8 页固定抽样 <code>pagemap</code> PFN）。</p>
        <p><strong>核心核对口径：</strong><code>RSS</code> 在父子两边各算了一整遍共享页，真正不重复计算物理内存的总占用要看 <code>PSS</code>（独占页整算 + 共享页折半）与父子同页 PFN 比对。</p>
      </div>
    </details>`;
  }
  // thp
  const sizeLabel = runtime.regionKib ? kib(runtime.regionKib) : '32 MiB';
  const strideLabel = runtime.strideKib ? kib(runtime.strideKib) : (runtime.pattern === 'full' ? '4 KiB' : '2 MiB');
  return `<details class="original-brief-fold">
    <summary>原实验信息 · 拓展实验说明与运行参数（thp_probe.c）</summary>
    <div class="original-brief-body">
      <p><strong>实验背景与目的：</strong>接续 3.3 探究页面粒度对物理内存与缺页中断的影响：两组程序执行完全一致的虚拟内存写入，只切换 <code>madvise(..., MADV_NOHUGEPAGE / MADV_HUGEPAGE)</code>（或进程级 <code>PR_SET_THP_DISABLE</code>）开关。</p>
      <p><strong>本次运行参数：</strong>目标映射 <strong>${esc(sizeLabel)}</strong>（先 <code>PROT_NONE</code> 预留再用 <code>mprotect</code> 按 2 MiB 对齐开放），写入步长 <strong>${esc(strideLabel)}</strong>，计划写入 <strong>${esc(String(runtime.writes ?? '—'))}</strong> 次。</p>
      <p><strong>核心核对口径：</strong>对比关闭大页与请求大页两组的 <code>Rss</code>、<code>AnonHugePages</code> 与本步次缺页次数（<code>action_minor</code>），理解“稀疏写省内存需关大页、密集写降缺页宜开大页”的权衡。</p>
    </div>
  </details>`;
}

/**
 * 渲染 COW 读图三元状态胶囊（标清：谁、哪个时间点、抽样范围）。
 * @param {object|null} sample 当前步骤采样
 * @param {object|null} cowInfo 案例 data.cow
 * @returns {string}
 */
export function renderCowContextBadges(sample, cowInfo = null) {
  if (!sample) return '';
  const who = sample.role === 'child' ? '子进程视角' : '父进程视角';
  const stageMap = {
    untouched: 'fork 前 · 刚建映射未读写',
    read_all: 'fork 前 · 逐页只读',
    write_quarter: 'fork 前 · 父写入 1/4',
    write_all: 'fork 前 · 父已写满',
    fork_shared: '刚 fork · 父子均未改写',
    child_write: cowInfo?.written_pages === 0 ? 'fork 后 · 子进程未改写（零改写对照）' : `fork 后 · 子进程改写 ${cowInfo?.fraction || '1/4'}`,
    child_write_quarter: 'fork 后 · 子进程改写 1/4'
  };
  const stage = stageMap[sample.phase] || sample.phase;
  const sampled = sample.pagemap?.sampled_count;
  const scope = sampled ? `页表范围：固定抽样 ${sampled} 页` : '指标范围：目标匿名映射整段';
  return `<div class="cow-context-badges" aria-label="当前读图视角">
    <span class="ctx-pill is-role">${esc(who)}</span>
    <span class="ctx-pill is-stage">${esc(stage)}</span>
    <span class="ctx-pill is-scope">${esc(scope)}</span>
  </div>`;
}
