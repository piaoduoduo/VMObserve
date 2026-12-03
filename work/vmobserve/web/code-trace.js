import { esc, kib } from './ui.js';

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
        'p = mmap(NULL, 512*MiB, RW, PRIVATE|ANON, -1, 0);',
        `madvise(p, 512*MiB, ${adviceName});`,
        '/* 写 A 段：前 1/4（共 32768 页，每 4 KiB 写 1 字节） */',
        'for (i = 0; i < N/4; ++i) p[i * 4096] = \'A\';',
        '/* 写 B 段：累计写到 1/2 */',
        'for (; i < N/2; ++i)      p[i * 4096] = \'B\';',
        '/* 写 C 段：写完剩余 1/2 */',
        'for (; i < N; ++i)        p[i * 4096] = \'C\';',
        'munmap(p, 512*MiB);'
      ]
      : [
        '/* 课内 3.3：申请 512 MiB 后按 4 KiB 分三段写入 */',
        '/* ① 申请前：先拍一次基准快照 */',
        'unsigned char *p = malloc(512UL * 1024 * 1024);',
        '/* ③ 写 A 段：前 1/4（32768 个页首字节） */',
        'for (i = 0; i < N/4; ++i) p[i * 4096] = \'A\';',
        '/* ④ 写 B 段：累计写到 1/2（65536 个页首） */',
        'for (; i < N/2; ++i)      p[i * 4096] = \'B\';',
        '/* ⑤ 写 C 段：写完整块 512 MiB */',
        'for (; i < N; ++i)        p[i * 4096] = \'C\';',
        'free(p);'
      ];
    const phase = String(stepKey || 'before_alloc');
    const cMap = controlled
      ? {
        before_alloc: { done: [2], cur: [2], cap: '进程刚就位并设好大页总开关，512 MiB 还没影子。' },
        allocated: { done: [2], cur: [3, 4], cap: '一口气圈出 512 MiB 虚拟地盘并贴上 madvise 标签，但一字节都还没写！' },
        write_quarter: { done: [2, 3, 4], cur: [5, 6], cap: '每隔 4 KiB 敲 1 字节，写完前 1/4（128 MiB），缺页机制正式开工！' },
        write_half: { done: [2, 3, 4, 5, 6], cur: [7, 8], cap: '继续推进到 B 段，累计踩实 256 MiB。' },
        write_all: { done: [2, 3, 4, 5, 6, 7, 8], cur: [9, 10], cap: '收官写入 C 段，512 MiB 全部翻牌入住物理内存。' },
        freed: { done: [2, 3, 4, 5, 6, 7, 8, 9, 10], cur: [11], cap: '调用 munmap 退租，512 MiB 映射从 smaps 里干脆利落地撤掉。' }
      }
      : {
        before_alloc: { done: [], cur: [2], cap: '还没调用 malloc，先给进程拍一张“空手出发”的基准照。' },
        allocated: { done: [2], cur: [3], cap: '刚向系统要到 512 MiB 虚拟地址，但里面一字节都还没写，看看内存条动没动！' },
        write_quarter: { done: [2, 3], cur: [4, 5], cap: '往 A 段（前 1/4）每隔 4 KiB 写入一个 \'A\'，首次触碰才真正唤醒按需调页。' },
        write_half: { done: [2, 3, 4, 5], cur: [6, 7], cap: '接着往 B 段写 \'B\'，累计写满一半（256 MiB），物理页跟着同步翻倍。' },
        write_all: { done: [2, 3, 4, 5, 6, 7], cur: [8, 9], cap: '把剩下的 C 段全部写上 \'C\'，131,072 张 4 KiB 物理页全部落位。' },
        freed: { done: [2, 3, 4, 5, 6, 7, 8, 9], cur: [10], cap: '调用 free 归还 512 MiB 超大块，glibc 直接通过 munmap 还给内核。' }
      };
    const spec = cMap[phase] || cMap.before_alloc;
    return {
      title: controlled ? '对应 C 源码（group3_demand.c 对照模式）' : '对应 C 源码（lab3_3/demand.c 核心）',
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
      'for (i = 0; i < pages; ++i) sum += p[i*4096]; /* 只读 */',
      'for (i = 0; i < pages; i += 4) p[i*4096] = 1; /* 写 1/4 */',
      'for (i = 0; i < pages; ++i)    p[i*4096] = 1; /* 写满 */',
      'pid_t child = fork();',
      '/* fork 后未改写：父子先同步各采一次 smaps/pagemap */',
      'if (child == 0) {',
      frac === '0'
        ? '  /* 本组改写比例为 0：子进程保持只读，不写入 */'
        : `  for (i = 0; i < pages; i += stride) p[i*4096] = 2; /* 改写 ${frac} */`,
      '}',
      '/* 改写后：父子同步核对 PSS、PFN 与页首校验和 */'
    ];
    const phase = String(stepKey || 'untouched');
    const notes = {};
    if (phase === 'fork_shared') notes[7] = role === 'child' ? '当前视角：子进程' : '当前视角：父进程';
    if (phase.startsWith('child_write')) notes[11] = role === 'child' ? '当前视角：子进程（已改写）' : '当前视角：父进程（未改写）';
    const map = {
      untouched: { done: [], cur: [2], cap: '父进程刚圈出一块私有匿名地盘，还没读写，内存条里还是空的。' },
      read_all: { done: [2], cur: [3], cap: '父进程逐页偷看 1 字节，内核机智地把所有只读页全指到同一张“共享零页”。' },
      write_quarter: { done: [2, 3], cur: [4], cap: '父进程每隔 4 页写个 1，被写到的页立刻告别零页、分到专属物理页框！' },
      write_all: { done: [2, 3, 4], cur: [5], cap: '父进程把每一页都写上 1，现在整块内存彻底落进物理内存条。' },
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

  // thp
  const pattern = runtime.pattern === 'full' ? 'full' : 'sparse';
  const strideExpr = pattern === 'sparse' ? '2 * MiB /* 每大页只写 1 字节 */' : '4096 /* 逐基础页写 */';
  const raw = [
    '/* 拓展实验：透明大页 THP 双组对照（32 MiB） */',
    'p = mmap(NULL, 32*MiB, RW, PRIVATE|ANON, -1, 0); /* 2MiB对齐 */',
    'madvise(p, 32*MiB, use_thp ? MADV_HUGEPAGE : MADV_NOHUGEPAGE);',
    '/* ② 写入前：先采一次 smaps，核对 Size 与 RSS */',
    `for (size_t off = 0; off < 32*MiB; off += ${strideExpr})`,
    '  p[off] = 1;',
    '/* ④ 读回求和：验证两种页粒度下程序逻辑完全一致 */',
    'for (off = 0; off < 32*MiB; off += stride) sum += p[off];'
  ];
  const step = Number(stepKey) || 0;
  const map = [
    { done: [], cur: [2, 3], cap: '两组划出完全一样的 32 MiB 地盘，唯一手脚就是把大页开关一关一开！' },
    { done: [2, 3], cur: [4], cap: '动手写入前先拍底照：32 MiB 虚拟地址挂好了，物理内存却几乎是 0。' },
    { done: [2, 3, 4], cur: [5, 6], cap: '两组跑完一模一样的写入循环——立刻见分晓：4 KiB 小页 vs 2 MiB 大页差多少！' },
    { done: [2, 3, 4, 5, 6], cur: [7, 8], cap: '逐个读回算总和：结果分毫不差，说明底层换了大页，程序自己完全无感。' }
  ];
  const spec = map[Math.min(Math.max(0, step), map.length - 1)];
  return {
    title: '对应 C 源码（thp_probe.c 核心）',
    caption: spec.cap,
    lines: markLines(raw, spec.done, spec.cur)
  };
}

/**
 * 渲染可折叠的同屏 C 源码步进高亮卡片（默认折叠并在标题栏预览当前执行行，点击展开看完整上下文）。
 * @param {ReturnType<typeof buildCodeTrace>} trace
 * @returns {string}
 */
export function renderCodeTracePanel(trace) {
  if (!trace?.lines?.length) return '';
  const activeLines = trace.lines.filter(line => line.state === 'current');
  const previewLine = activeLines.find(line => !line.code.trim().startsWith('/*')) || activeLines[0] || trace.lines[0];
  const previewSnippet = previewLine ? previewLine.code.trim() : '';
  const previewNum = previewLine ? `第 ${previewLine.num} 行` : '';
  return `<details class="code-trace-panel" aria-label="${esc(trace.title)}">
    <summary class="code-trace-summary">
      <span class="code-trace-badge">C 源码</span>
      <span class="code-trace-current-preview">
        <strong>${esc(previewNum)}</strong>
        <code>${esc(previewSnippet)}</code>
      </span>
      <span class="code-trace-toggle">展开完整代码</span>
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
    ${watchHint ? `<p class="curiosity-watch">${esc(watchHint)}</p>` : ''}
  </div>`;
}

/**
 * 渲染“点完之后”的本步收束与下一步引子卡片（放在下一步按钮正上方，把单步现象串成逻辑线）。
 * @param {string} summary 一句话点破本步刚看到的机制现象
 * @param {string} nextHook 抛给下一步的衔接问题（最后一步可给动手/进入下一站提示）
 * @returns {string}
 */
export function renderStepTakeaway(summary, nextHook = '') {
  if (!summary) return '';
  return `<div class="step-takeaway" role="note" aria-label="本步小结与下一步">
    <span class="takeaway-tag">这一步你看懂了什么？</span>
    <p class="takeaway-summary">${esc(summary)}</p>
    ${nextHook ? `<p class="takeaway-next">→ ${esc(nextHook)}</p>` : ''}
  </div>`;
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
