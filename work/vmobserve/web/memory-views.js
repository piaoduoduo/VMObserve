import { $, state, esc, kib, table, runTargetLabel, evidenceButtons, stepNavigation, stepExplanation, stepControls, sampleReadings, lessonPractice, missingReading, thpPairs } from './ui.js';
import { normalizePagemap, renderCowPagemapPanel, renderThpPagemapPanel, resolveDiagnosisGuard } from './pagemap-view.js';
import { buildCodeTrace, renderCodeTracePanel, renderActionSyncBanner, renderStepPrompt, renderStepTakeaway, renderCowContextBadges, renderOriginalLabBrief } from './code-trace.js';

function renderTHP() {
  const groups = thpPairs(state.report.cases);
  if (!groups.length) { $('#content').innerHTML = missingReading(); return; }
  state.selected = Math.min(state.selected, groups.length - 1);
  const { policy, pattern, cases: pair } = groups[state.selected];
  const sides = (policy ? ['disable','allow'] : ['off','on']).map(value => pair.find(c =>
    (policy ? c.parameters.process_thp : c.parameters.thp) === value));
  const labels = policy ? ['进程禁止', '进程允许'] : ['关闭大页', '请求大页'];
  const titles = ['设置对照', '写入前', '按步长写入', '读回核对'];
  state.phase = Math.min(Math.max(0, state.phase), titles.length - 1);
  const step = state.phase;
  const phase = step === 1 ? 'untouched' : 'after_write';
  const conditions = sides.map(c => c?.data?.condition);
  const samples = sides.map(c => c?.data?.samples.find(s => s.phase === phase));
  const values = sides.map(c => c?.data?.value_check);
  const context = { caseRecord: sides[0], peerCaseRecord: sides[1], findings: state.report.diagnosis?.findings };
  const readings = step === 0 ? conditions : step === 3 ? values : samples;
  const describe = (records, f) => records.map((v, i) => labels[i] + (v ? f(v) : '：未采到')).join('；') + '。';
  const bytesLabel = n => n == null ? '—' : kib(n / 1024);
  const rows = labels.map((name, i) => {
    const ct = conditions[i], sample = samples[i], check = values[i];
    if (step === 0) return [name, ct ? bytesLabel(ct.region_bytes) : '—', ct ? bytesLabel(ct.stride_bytes) : '—', ct?.writes ?? '—'];
    if (step === 3) return [name, ct?.writes ?? '—', check?.sum ?? '—', check ? (check.ok ? '相符' : '有偏差') : '未采到'];
    return [name, kib(sample?.rss_kib), kib(sample?.huge_kib), step === 1 ? kib(sample?.size_kib) : sample?.action_minor ?? '—'];
  });
  let explanation, headers, compareVisual = '';
  if (step === 0) {
    explanation = stepExplanation(policy ? '两组都调用 madvise 请求透明大页，只改变进程是否允许使用大页的开关。' : '两组各自建立匿名映射，一组调用 madvise 关闭透明大页，另一组请求大页，其余写法完全一致。',
      'Linux 记下两段映射的大页策略。后面要去 smaps 里看 AnonHugePages（透明大页实际占用的内存），才能判断究竟用上了没有。',
      describe(conditions, ct => policy ? `的进程禁止标志为 ${ct.process_thp_disabled ?? '未记录'}` : `划出 ${bytesLabel(ct.region_bytes)} 区域，起点${ct.huge_aligned ? '已' : '未记录是否'}按大页边界对齐`));
    headers = ['组别', '区域大小', '写入步长', '计划写入次数'];
  } else if (step === 1) {
    explanation = stepExplanation('程序停在第一次写入之前，先各读一次目标映射的 smaps。',
      'Size 是只登记的虚拟地址大小，RSS 则是真正住进内存条的物理内存大小。还没写入时，两者应该差很远。',
      describe(samples, s => `的虚拟 Size 为 ${kib(s.size_kib)}，物理 RSS 只有 ${kib(s.rss_kib)}`));
    headers = ['组别', '驻留 RSS', '其中匿名大页', '映射 Size'];
  } else if (step === 2) {
    const writePlan = ct => `在 ${bytesLabel(ct.region_bytes)} 里每隔 ${bytesLabel(ct.stride_bytes)} 只写 1 字节（共写 ${ct.writes} 字节）`;
    const same = conditions.every(ct => ct && ct.region_bytes === conditions[0]?.region_bytes && ct.stride_bytes === conditions[0]?.stride_bytes && ct.writes === conditions[0]?.writes);
    explanation = stepExplanation(same ? '两组都' + writePlan(conditions[0]) + '，写完立即采样。' : describe(conditions, writePlan),
      '写 1 字节需要可写物理页框：关大页时 Linux 按 4 KiB 分配清零页框并建映射；开透明大页（THP）后，碰 1 字节就可能整张分配 2 MiB 透明大页（AnonHugePages）。',
      `看下方两个 RSS 与前两列：` + describe(samples, s => `组 RSS ${kib(s.rss_kib)}（匿名大页 ${kib(s.huge_kib)}）`) +
      (samples[0]?.rss_kib > 0 && samples[1]?.rss_kib > samples[0].rss_kib ? `${labels[1]}组是${labels[0]}组的 ${Number((samples[1].rss_kib / samples[0].rss_kib).toFixed(2))} 倍。` : ''));
    headers = ['组别', '驻留 RSS', '其中匿名大页', '写入时次缺页'];
    if (samples.every(Boolean) && !resolveDiagnosisGuard(context).caseBlocked) {
      const pageKib = Math.round((conditions[0]?.page_bytes || 4096) / 1024);
      const hugeKib = Math.round((conditions[1]?.huge_bytes || 2097152) / 1024);
      const r0 = samples[0].rss_kib || 0, r1 = samples[1].rss_kib || 0;
      const f0 = samples[0].action_minor, f1 = samples[1].action_minor;
      const maxR = Math.max(1, r0, r1);
      const ratio = r0 > 0 && r1 > 0 ? Number((r1 / r0).toFixed(2)) : null;
      let formulaLine = '';
      if (f0 != null && f1 != null && samples[1].huge_kib > 0 && samples[0].huge_kib === 0 && f0 * pageKib === r0) {
        const hugePages = Math.round(samples[1].huge_kib / hugeKib);
        const rem = r1 - hugePages * hugeKib;
        if (rem >= 0) {
          const faultLead = f0 === f1 ? `同为 ${f0} 次缺页` : `${labels[0]} ${f0} 次 vs ${labels[1]} ${f1} 次缺页`;
          const rightTerm = `${hugePages} × ${kib(hugeKib)}${rem > 0 ? ` + ${kib(rem)}` : ''} = ${kib(r1)}`;
          formulaLine = `${faultLead}：<strong>${f0} × ${kib(pageKib)} = ${kib(r0)}</strong> vs <strong>${rightTerm}</strong>`;
        }
      }
      if (!formulaLine) {
        formulaLine = `${labels[0]}（${f0 ?? '—'} 次缺页）RSS <strong>${kib(r0)}</strong> vs ${labels[1]}（${f1 ?? '—'} 次缺页）RSS <strong>${kib(r1)}</strong>`;
      }
      compareVisual = `<div class="formula-callout"><span class="formula-tag">页粒度对比算式</span><p>${formulaLine}</p></div>
        <div class="thp-compare-bars" aria-label="物理内存占用倍数对比">
          <div class="thp-bar-head"><span>物理内存占用对比（RSS）</span>${ratio != null ? `<strong class="ratio-badge">${ratio === 1 ? '1× · 占用相等' : `${ratio}× 差距`}</strong>` : ''}</div>
          ${[0, 1].map(idx => {
            const val = idx === 0 ? r0 : r1;
            const pct = Math.max(0, Math.min(100, (val / maxR) * 100));
            const accent = idx === 1 && r1 > r0;
            return `<div class="thp-bar-row"><span class="thp-bar-label">${esc(labels[idx])}</span>
              <div class="thp-bar-track"><div class="thp-bar-fill ${accent ? 'is-huge' : ''}" style="width:${pct}%"></div></div>
              <span class="thp-bar-val">${esc(kib(val))}</span></div>`;
          }).join('')}
        </div>`;
    }
  } else {
    explanation = stepExplanation('程序沿同样的步长把刚才写过的字节逐个读回来求和，核对内容是否一致。',
      '不论底层用 4 KiB 小页还是 2 MiB 大页，程序读写虚拟地址看到的逻辑完全一样（透明大页对程序逻辑本身是“透明”的）。',
      describe(values, v => `读回求和为 ${v.sum}，与预期写入次数${v.ok ? '完全一致' : '有偏差'}`));
    headers = ['组别', '预期总和', '实测总和', '核对'];
  }
  const evidence = sides.map((c, i) => {
    if (!c?.artifacts) return '';
    const opts = step === 0 || step === 3 ? { recordKind: step === 0 ? 'condition' : 'values' } : {phase};
    return `<div class="raw-links"><strong>${labels[i]}</strong>${evidenceButtons(c, {...opts, stepLabel: titles[step], labels: {smaps: '找 RSS 和匿名大页（smaps）', pagemap: '查相邻抽样页（pagemap）', jsonl: '核对本步读数（JSONL）'}}, opts.recordKind ? ['jsonl'] : ['jsonl', 'smaps', 'pagemap'])}</div>`;
  }).join('');
  const samePolicy = groups.map((g,i) => ({...g,i})).filter(g => g.policy === policy);
  const patterns = new Map(samePolicy.map(g => [g.pattern, samePolicy.find(x => x.pattern === g.pattern).i]));
  patterns.set(pattern, state.selected);
  const writeName = p => p === 'sparse' ? '稀疏写（每 2 MiB 写 1 字节）' : '连续写（每 4 KiB 写 1 字节）';
  const selector = patterns.size > 1 ? `<div class="lesson-conditions" role="group" aria-label="切换写入方式"><span class="conditions-label">写入方式</span>${[...patterns].map(([p,i]) => `<button data-condition="${i}" aria-pressed="${i === state.selected}">${writeName(p)}</button>`).join('')}</div>` : '';
  const settings = `<label>复做条件 <select id="thp-recipe">${['advice','process'].flatMap(kind => ['sparse','full'].map(p => `<option value="${kind}-${p}" ${kind === (policy ? 'process' : 'advice') && p === pattern ? 'selected' : ''}>${kind === 'process' ? '进程开关' : '映射开关'} · ${writeName(p)}</option>`)).join('')}</select></label>`;
  const complete = sides.every(c => c?.data?.samples?.length);
  const observation = complete ? writeName(pattern) + '，' + sides.map((c,i) =>
    labels[i] + '：RSS ' + kib(c.data.samples.at(-1).rss_kib) + '，匿名大页 ' + kib(c.data.samples.at(-1).huge_kib)).join('；') : '';
  const guard = resolveDiagnosisGuard(context);
  const regionLabel = conditions[0]?.region_bytes != null ? bytesLabel(conditions[0].region_bytes) : '目标';
  const hasPagemap = samples.some(sample => Boolean(normalizePagemap(sample)));
  const r0 = samples[0]?.rss_kib ?? null, r1 = samples[1]?.rss_kib ?? null;
  const h0 = samples[0]?.huge_kib ?? null, h1 = samples[1]?.huge_kib ?? null;
  const f0 = samples[0]?.action_minor ?? null, f1 = samples[1]?.action_minor ?? null;
  const ratio = r0 > 0 && r1 > 0 ? Number((r1 / r0).toFixed(2)) : null;

  const thpPrompts = [
    [policy
      ? `两组划出同样的 ${regionLabel} 区域并都请求透明大页，仅切换进程级开关——写入后物理驻留会相同吗？`
      : `两组划出同样的 ${regionLabel} 区域，只切换透明大页建议——按相同方式写入后，物理驻留会一样吗？`,
    '点开下方 C 源码条，确认两组唯一不同的变量就是透明大页条件。'],
    ['动手写之前，两组的物理驻留（RSS）会提前拉开差距吗？', '对比虚拟 Size 和物理 RSS，核对写入前的基线读数。'],
    [pattern === 'sparse'
      ? '两组都按大页步长只写少量字节，两组的物理驻留（RSS）和 AnonHugePages 实测相差多少？'
      : '两组都逐基础页写满目标区域，RSS、AnonHugePages 与本步次缺页各有什么变化？',
    hasPagemap
      ? '核对下方两组的 RSS、AnonHugePages、次缺页与抽样页表（Present / PFN）。'
      : '核对下方两组的 RSS、AnonHugePages 与本步次缺页读数。'],
    ['底层页粒度不同时，程序沿相同步长读回数据的总和是否一致？', '核对下方两组的预期总和与实测总和。']
  ];

  let step1Takeaway;
  if (samples.every(Boolean)) {
    step1Takeaway = [`写入前，${labels[0]} RSS ${kib(r0)}、${labels[1]} RSS ${kib(r1)}（映射 Size 为 ${kib(samples[0].size_kib)}）。`,
      '点下一步：执行相同写入循环，按实际 RSS、AnonHugePages 和次缺页对照两组差异。'];
  } else {
    step1Takeaway = ['本步至少有一组缺少写入前采样，请展开原始记录核对。', '点下一步查看写入后读数。'];
  }

  let step2Takeaway;
  if (guard.caseBlocked || !samples.every(Boolean)) {
    step2Takeaway = ['当前对照存在未通过校验或缺失采样的记录，以下读数不作为透明大页生效或倍数差距的确认依据。',
      '展开下方原始记录核对原因，或点下一步查看读回核对。'];
  } else if (h1 > 0 && h0 === 0) {
    if (pattern === 'sparse') {
      const ratioText = ratio != null && ratio > 1 ? `，${labels[1]}组 RSS 约为${labels[0]}组的 ${ratio} 倍` : '';
      const pteText = hasPagemap ? '，下方页表抽样可核对未写邻页的 Present 状态。' : '，以 smaps 的 AnonHugePages 与 RSS 实测为准。';
      step2Takeaway = [`${labels[1]}组实测 AnonHugePages 为 ${kib(h1)}（RSS ${kib(r1)}），${labels[0]}组 AnonHugePages 为 0 KiB（RSS ${kib(r0)}）${ratioText}${pteText}`,
        '点下一步：核对两组读回总和，确认底层页粒度变化对程序逻辑透明。'];
    } else {
      step2Takeaway = [`两组 RSS 分别为 ${kib(r0)} 与 ${kib(r1)}；${labels[1]}组实测 AnonHugePages 为 ${kib(h1)}，本步次缺页 ${f1 ?? '—'} 次（${labels[0]}组为 ${f0 ?? '—'} 次）。`,
        '点下一步：核对两组读回总和，确认底层页粒度变化对程序逻辑透明。'];
    }
  } else {
    step2Takeaway = [`${labels[1]}组本步实测 AnonHugePages 为 ${kib(h1)}（RSS ${kib(r1)}，次缺页 ${f1 ?? '—'} 次），${labels[0]}组为 ${kib(h0)}（RSS ${kib(r0)}，次缺页 ${f0 ?? '—'} 次）；本轮未观察到匿名大页驻留差异。`,
      '展开下方原始记录核对进程大页开关与 smaps，或点下一步查看读回核对。'];
  }

  const allValuesOk = values.every(v => v?.ok === true);
  const thpTakeaways = [
    [policy ? '两组区域大小、对齐方式与写入循环一致，仅切换进程级透明大页开关。' : '两组区域大小、对齐方式与写入循环一致，仅切换映射级透明大页建议。',
      '点下一步：动手写之前，先核对两组的初始 RSS 基线。'],
    step1Takeaway,
    step2Takeaway,
    [allValuesOk
      ? '两组读回总和均与预期写入次数一致，说明底层页粒度变化对上层程序逻辑保持透明。'
      : '至少一组读回结果未采到或与预期有偏差，请展开下方 JSONL 原文核对。',
    '可以调整下方条件再跑一组对照，或继续第 4 组，观察进程的创建、替换与回收。']
  ];
  const thpCodeTrace = buildCodeTrace('thp', step, { pattern });
  const thpCodePanel = renderCodeTracePanel(thpCodeTrace);
  const thpBrief = renderOriginalLabBrief('thp', {
    pattern,
    regionKib: conditions[0]?.region_bytes != null ? conditions[0].region_bytes / 1024 : null,
    strideKib: conditions[0]?.stride_bytes != null ? conditions[0].stride_bytes / 1024 : null,
    writes: conditions[0]?.writes
  });
  const preSamples = sides.map(c => c?.data?.samples.find(s => s.phase === 'untouched'));
  const thpReadingsList = (() => {
    if (step === 0) {
      const reg = conditions[0]?.region_bytes != null ? bytesLabel(conditions[0].region_bytes) : '—';
      const stride = conditions[0]?.stride_bytes != null ? bytesLabel(conditions[0].stride_bytes) : '—';
      return [
        ['目标区域大小', reg, { primary: true, explain: '两组虚拟范围完全一致', delta: policy ? '切换进程全局开关' : '只切换 madvise 建议', tone: 'flat' }],
        ['计划写入动作', `${conditions[0]?.writes ?? '—'} 次写`, { primary: true, explain: `每隔 ${stride} 只写 1 字节`, delta: '写入动作两边一模一样', tone: 'flat' }]
      ];
    }
    if (step === 1) {
      return [
        [`${labels[0]} · 写入前 RSS`, kib(r0), { primary: true, explain: `虚拟 Size ${kib(samples[0]?.size_kib)}`, delta: '还没写入，物理占用极少', tone: 'flat' }],
        [`${labels[1]} · 写入前 RSS`, kib(r1), { primary: true, explain: `虚拟 Size ${kib(samples[1]?.size_kib)}`, delta: '两组此时起点几乎一致', tone: 'flat' }]
      ];
    }
    if (step === 2) {
      const dr0 = r0 != null && preSamples[0]?.rss_kib != null ? r0 - preSamples[0].rss_kib : null;
      const dr1 = r1 != null && preSamples[1]?.rss_kib != null ? r1 - preSamples[1].rss_kib : null;
      const dh1 = h1 != null && preSamples[1]?.huge_kib != null ? h1 - preSamples[1].huge_kib : null;
      const deltaText = (diff, suffix = '') => {
        if (diff == null) return '缺少写入前或本步采样';
        if (diff === 0) return '与写入前相同';
        return `较写入前 ${diff > 0 ? '+' : '−'}${kib(Math.abs(diff))} ${diff > 0 ? '↑' : '↓'}${suffix}`;
      };
      return [
        [`${labels[0]} · 写后 RSS`, kib(r0), {
          primary: true,
          explain: `${f0 ?? '—'} 次缺页 · 匿名大页 ${kib(h0)}`,
          delta: deltaText(dr0),
          tone: dr0 > 0 ? 'up' : dr0 < 0 ? 'down' : 'flat',
          changed: Boolean(dr0)
        }],
        [`${labels[1]} · 写后 RSS`, kib(r1), {
          primary: true,
          explain: `${f1 ?? '—'} 次缺页 · 匿名大页 ${kib(h1)}`,
          delta: deltaText(dr1, dr1 > 0 && ratio != null && ratio > 1 ? `（约 ${ratio}×）` : ''),
          tone: dr1 > 0 ? 'up' : dr1 < 0 ? 'down' : 'flat',
          changed: Boolean(dr1)
        }],
        ['匿名大页差距', `${kib(h0)} vs ${kib(h1)}`, {
          explain: 'AnonHugePages（实际占用的 2 MiB 大页）',
          delta: !samples.every(Boolean)
            ? '缺少完整对比采样'
            : Number.isFinite(dh1) && dh1 > 0
              ? `${labels[1]}新增 +${kib(dh1)} ↑`
              : '本轮两组均未分到大页',
          tone: Number.isFinite(dh1) && dh1 > 0 ? 'up' : 'flat',
          changed: Boolean(samples.every(Boolean) && Number.isFinite(dh1) && dh1 > 0)
        }]
      ];
    }
    return [
      [`${labels[0]} · 读回校验`, values[0] ? String(values[0].sum) : '—', { primary: true, explain: `预期 ${conditions[0]?.writes ?? '—'}`, delta: values[0]?.ok ? '逐字节完全一致 ✓' : '待核对', tone: 'flat' }],
      [`${labels[1]} · 读回校验`, values[1] ? String(values[1].sum) : '—', { primary: true, explain: `预期 ${conditions[1]?.writes ?? '—'}`, delta: values[1]?.ok ? '底层换页粒度对代码透明 ✓' : '待核对', tone: 'flat' }]
    ];
  })();
  const thpWatch = [
    '两组代码与写入动作完全一致，只切换透明大页开关',
    '写入前先记基线：大块虚拟区间已建，物理 RSS 尚未拉大',
    samples.every(Boolean) && h1 > 0 && h0 === 0
      ? `同样写 ${conditions[0]?.writes ?? '少量'} 字节，${labels[1]}组触发了 ${kib(h1)} 透明大页`
      : '对比写入后的两组 RSS、AnonHugePages 与次缺页变化',
    allValuesOk ? '两组读回总和完全相等，证明大页对程序逻辑透明' : '核对两组读回数据总和'
  ];
  const thpSyncBanner = renderActionSyncBanner(thpCodeTrace, thpWatch[step] || '', step === 2);
  const thpGranularityVisual = step === 2 && samples.every(Boolean) && !guard.caseBlocked && h0 === 0 && h1 > 0
    ? `<div class="thp-granularity-card" role="note" aria-label="按本轮写入方式比较两组实测">
          <div class="thp-g-side">
            <strong>${esc(labels[0])} · ${pattern === 'full' ? '每个基础页都写过' : '隔开写，每次只写一个字节'}</strong>
            <div class="thp-g-blocks is-small"><span class="thp-g-touch">驻留 ${esc(kib(r0))}</span><span class="thp-g-empty">匿名大页 ${esc(kib(h0))} · 次缺页 ${esc(f0 ?? '—')} 次</span></div>
          </div>
          <div class="thp-g-side is-huge">
            <strong>${esc(labels[1])} · 写入位置相同，这组用上了大页</strong>
            <div class="thp-g-blocks is-huge"><span>驻留 ${esc(kib(r1))}，其中匿名大页 ${esc(kib(h1))} · 次缺页 ${esc(f1 ?? '—')} 次</span></div>
          </div>
        </div>`
    : '';
  $('#content').innerHTML = `<section class="seq-reading focused-lesson"><header class="focus-intro"><small class="question-kicker">拓展实验 · 透明大页 · ${writeName(pattern)}</small>
    <h1>${pattern === 'full' ? '每页都写一遍，大页会怎样影响缺页次数？' : '同样隔开写几个字节，两组各占多少物理内存？'}</h1>
    ${thpBrief}</header>
    ${selector}${stepNavigation(titles, step, 'data-course-step')}
    <section id="sequence-result" class="seq-panel"><h2>${titles[step]}</h2>
    ${renderStepPrompt(...(thpPrompts[step] || []))}
    ${thpSyncBanner}
    ${thpCodePanel}
    ${sampleReadings(thpReadingsList)}${compareVisual}${thpGranularityVisual}${readings.some(Boolean) ? `<details class="secondary-fold mechanism-fold"><summary>展开本步详细文字讲解（程序 / 内核 / 实测）</summary>${explanation}</details>` : missingReading()}${table(headers, rows)}
    ${(step === 1 || step === 2) && samples.some(Boolean)
      ? (hasPagemap
        ? `<details class="secondary-fold pagemap-fold"><summary>进阶实证：从 /proc/pid/pagemap 看 2 MiB 物理页帧连续性对照</summary>${renderThpPagemapPanel(samples, labels, undefined, context)}</details>`
        : renderThpPagemapPanel(samples, labels, undefined, context))
      : ''}
    <details class="secondary-fold"><summary>用两组原始读数核对大页是否生效</summary>
      <p class="raw-guide">${hasPagemap ? '可点下方按钮核对两组 <code>smaps</code>（Rss / AnonHugePages）与 <code>pagemap</code> 相邻抽样页。' : '可点下方按钮核对两组 <code>smaps</code> 里的 Rss 与 AnonHugePages 读数。'}</p>
      ${evidence}</details>
    ${step === titles.length - 1 ? lessonPractice('thp', '再跑一组，比较大页占用', observation, settings, `选好开关与写入方式后点按钮，将在${runTargetLabel()}实跑 1 对大页对照进程（约数秒）；如果一直停在这一步，跑完会自动切到新记录并与本次对照`) : ''}
    ${renderStepTakeaway(thpTakeaways[step]?.[0], thpPrompts[step + 1]
      ? '下一步先猜：' + thpPrompts[step + 1][0] : thpTakeaways[step]?.[1])}
    ${step === titles.length - 1 ? '<div class="raw-links"><a class="btn-link" href="/labs/extensions">返回拓展实验目录</a></div>' : ''}
    ${stepControls(step, titles.length, '<a class="btn-link primary" href="/labs/4.1">继续 4.1 · 进程实验 →</a>')}</section></section>`;
}
function cowStep(s, c) {
  const cow = c.data.cow;
  const child = s.role === 'child', who = child ? '子' : '父';
  const memory = `${who}进程看目标映射，RSS（页表指着多少算多少）是 ${kib(s.rss_kib)}；按共享比例分摊后的 PSS 是 ${kib(s.pss_kib)}。`;
  const faults = `这一步发生了 ${s.action_minor} 次缺页（都不需要从磁盘读入页面）。`;
  switch (s.phase) {
    case 'untouched': return ['建立映射', '父进程用 mmap 划出一段私有匿名映射，此时还没有任何读写。', 'Linux 只在映射表里登记虚拟地址区间，物理页等到真正访问时再分配。', `映射大小（Size）为 ${kib(s.size_kib)}，` + memory];
    case 'read_all': return ['逐页读取', '父进程从每一张基础页读 1 个字节并求和，全块还没写过数据。', '没写过的匿名页第一次读取固定得到 0。Linux 让这些只读页统一指向全系统共用的“零页”并建立只读页表映射，不急着分配独立物理页框。', faults + memory];
    case 'write_quarter': return ['间隔写入', '父进程每隔四页，把页首字节改写成 1。', '只要往页里写数据，共享零页就不能用了：Linux 触发匿名页次缺页（不读磁盘），现配一块清零的物理页框并建好可写映射；对照上一步就能看到 RSS 上涨。', faults + memory];
    case 'write_all': return ['写遍各页', '父进程把每一页的头一个字节都写成 1。', '已经配好可写页的地址直接写入不缺页，其余还没写过的页都在首次写入时分配清零物理页框并建映射。', faults + memory];
    case 'fork_shared': return ['刚 fork · ' + who, child ? '子进程启动就绪、通过管道等改写信号，先取子进程此时的快照。' : '父进程调用 fork 创建子进程并等其就绪，先取父进程的快照。',
      'fork 刚结束时，两个进程有各自独立的页表，但先指向同一批物理页：映射区间（VMA）在 smaps 里仍保持 rw-p 可写权限，只是内核把底层页表项（PTE）临时设为只读共享。注意两个指标：RSS 在两边各把共享页算了一整遍，PSS（按份平摊）则把两人共用的页各算 1/2。',
      `看下方前三个数：${memory}`];
    case 'child_write_quarter':
    case 'child_write': {
      const zero = cow?.written_pages === 0;
      const check = c.data.value_check;
      const result = child && check ? `读回各页首字节求和，父进程为 ${check.parent_sum}，子进程为 ${check.child_sum}。${zero ? '两边都保留了原值。' : '比较两个和，可以检查子进程改写后父进程的内容是否保持原样。'}这一步子进程发生了 ${s.action_minor} 次次缺页。` : '';
      return [(zero ? '保持共享 · ' : '改写后 · ') + who,
        (zero ? '这一组让子进程不改写任何页。' : '子进程按设定比例把选中页的首字节改成 2。') + (child ? '现在切换到子进程视角。' : '父进程没有改写任何内容，现在先看父进程视角。'),
        zero ? '两边都没有改写共享页，VMA 虽为 rw-p 但共享页表项仍保持只读，Linux 不必复制物理页框，PSS 保持每人 1/2。' : '子进程往页里写“2”时触发写保护缺页；内核核对 VMA 允许写入（rw-p）而 PTE 临时只读，于是触发写时复制（COW）：只给被改写的页现拷一份新物理页框并恢复该页 PTE 可写，父进程依然守着写“1”的旧页，其余未动页继续共享。',
        child && check ? result : memory];
    }
    default: return [s.phase, '程序在这个阶段记录目标映射。', '根据 smaps 对照驻留量与共享份额。', memory];
  }
}

function cowFormulaCallout(sample, peer, cow) {
  if (!sample || !peer) return '';
  const totalPss = sample.pss_kib + peer.pss_kib;
  if (sample.phase === 'fork_shared') {
    return `<div class="formula-callout"><span class="formula-tag">PSS 分摊算式</span><p>全部共享：单进程 <strong>${kib(sample.size_kib)} ÷ 2 = ${kib(sample.pss_kib)}</strong> → 父子合计 <strong>${kib(sample.pss_kib)} + ${kib(peer.pss_kib)} = ${kib(totalPss)}</strong></p></div>`;
  }
  if (!sample.phase.startsWith('child_write')) return '';
  const priv = cow?.written_kib ?? sample.private_dirty_kib;
  const shared = Math.max(0, sample.size_kib - priv);
  if (Math.abs(priv + shared / 2 - sample.pss_kib) > 4) {
    return `<div class="formula-callout"><span class="formula-tag">PSS 分摊观测</span><p>单进程实测 PSS <strong>${kib(sample.pss_kib)}</strong> → 父子合计 <strong>${kib(sample.pss_kib)} + ${kib(peer.pss_kib)} = ${kib(totalPss)}</strong></p></div>`;
  }
  let single = '';
  if (priv === 0) {
    single = `0 + ${kib(sample.size_kib)} ÷ 2 = ${kib(sample.pss_kib)}`;
  } else if (shared > 0) {
    single = `${kib(priv)} + ${kib(shared)} ÷ 2 = ${kib(sample.pss_kib)}`;
  } else {
    single = `${kib(priv)} + 0 = ${kib(sample.pss_kib)}`;
  }
  return `<div class="formula-callout"><span class="formula-tag">PSS 分摊算式（独占整算 + 共享折半）</span><p>单进程 <strong>${single}</strong> → 父子合计 <strong>${kib(sample.pss_kib)} + ${kib(peer.pss_kib)} = ${kib(totalPss)}</strong></p></div>`;
}

function renderBaseline() {
  const cases = state.report.cases.filter(c => c.suite === 'baseline');
  if (!cases.length) { $('#content').innerHTML = missingReading(); return; }
  state.selected = Math.min(state.selected, cases.length - 1);
  const c = cases[state.selected], samples = c.data?.samples || [];
  state.phase = Math.min(Math.max(0, state.phase), Math.max(0, samples.length - 1));
  const sample = samples[state.phase];

  const steps = samples.map(s => cowStep(s, c));
  const selected = steps[state.phase];
  const peer = sample && samples.find(s => s.phase === sample.phase && s.role !== sample.role);
  const prevSample = state.phase > 0 ? samples[state.phase - 1] : null;
  const prevPeer = prevSample && samples.find(s => s.phase === prevSample.phase && s.role !== prevSample.role);
  const rssDiff = sample && prevSample && sample.rss_kib != null && prevSample.rss_kib != null ? sample.rss_kib - prevSample.rss_kib : 0;
  const pssDiff = sample && prevSample && sample.pss_kib != null && prevSample.pss_kib != null ? sample.pss_kib - prevSample.pss_kib : 0;
  const readings = sample ? [
    ['驻留 RSS', kib(sample.rss_kib), rssDiff ? { primary: true, explain: '页表指着多少算多少', delta: `较上步 ${rssDiff > 0 ? '+' : '−'}${kib(Math.abs(rssDiff))} ${rssDiff > 0 ? '↑' : '↓'}`, tone: rssDiff > 0 ? 'up' : 'down', changed: true } : { primary: true, explain: '页表指着多少算多少' }],
    ['分摊 PSS', kib(sample.pss_kib), pssDiff ? { primary: true, explain: '按共享进程数折半分摊', delta: `较上步 ${pssDiff > 0 ? '+' : '−'}${kib(Math.abs(pssDiff))} ${pssDiff > 0 ? '↑' : '↓'}`, tone: pssDiff > 0 ? 'up' : 'down', changed: true } : { primary: true, explain: '按共享进程数折半分摊' }]
  ] : [];
  if (peer) {
    const totalNow = sample.pss_kib + peer.pss_kib;
    const totalPrev = prevSample && prevPeer ? prevSample.pss_kib + prevPeer.pss_kib : null;
    const totalDiff = totalPrev !== null ? totalNow - totalPrev : 0;
    readings.push(['父子 PSS 合计', kib(totalNow), totalDiff ? { delta: `较上步 +${kib(totalDiff)} ↑（分裂新副本）`, tone: 'up', changed: true } : undefined]);
  }
  if (sample && (['read_all','write_quarter','write_all'].includes(sample.phase) || (sample.role === 'child' && sample.phase.startsWith('child_write')))) {
    readings.push(['本步次缺页', sample.action_minor + ' 次', sample.action_minor > 0 ? { delta: '触发内核缺页处理', tone: 'up', changed: true } : undefined]);
  }
  const pssFormula = cowFormulaCallout(sample, peer, c.data?.cow);
  const fraction = c.data?.cow?.fraction ?? c.parameters.cow_fraction ?? '1/4';
  const settings = `<label>下次复做的改写比例 <select id="trial-fraction" data-mib="${esc(c.parameters.mib)}">${['0','1/8','1/4','1/2','1'].map(f => `<option value="${f}" ${f === (fraction === '0' ? '1/4' : '0') ? 'selected' : ''}>${f === '0' ? '不改写' : f === '1' ? '全部改写' : f}</option>`).join('')}</select></label>`;
  const final = samples.filter(s => s.phase.startsWith('child_write'));
  const observation = final.length === 2 ? `${c.parameters.mib} MiB，改写 ${fraction}，父子 PSS 合计 ${kib(final[0].pss_kib + final[1].pss_kib)}` : '';
  const mib = c.parameters.mib;
  const cowContext = { caseRecord: c, findings: state.report?.diagnosis?.findings };
  const readGuard = resolveDiagnosisGuard(cowContext, ['anonymous_zero_page']);
  const pairGuard = resolveDiagnosisGuard(cowContext, ['cow_pfn_split', 'cow_pfn_shared_control']);
  const currentPm = normalizePagemap(sample);
  const peerPm = normalizePagemap(peer);
  const hasSinglePfn = currentPm?.status === 'available' && currentPm.pfn_access === 'visible';
  const hasPairPfn = hasSinglePfn && peerPm?.status === 'available' && peerPm.pfn_access === 'visible';
  const totalPssText = sample ? kib(peer ? sample.pss_kib + peer.pss_kib : sample.pss_kib) : '—';
  const rssDoubled = kib((sample?.rss_kib || mib * 1024) * 2);

  const cowPrompts = {
    untouched: ['刚用 mmap 划出私有匿名映射且未读写时，物理驻留（RSS）是多少？', '点开下方 C 源码条确认起点，核对映射 Size 与 RSS。'],
    read_all: ['父进程逐页只读 1 字节后，RSS 与本步次缺页各是多少？',
      hasSinglePfn ? '结合下方 RSS、次缺页、只读校验与页表 PFN 核对是否共享同一零页。' : '结合下方 RSS、次缺页与诊断结论核对（当前记录无可见 PFN）。'],
    write_quarter: ['父进程每隔 4 页写入 1 后，目标映射 RSS 和次缺页怎样变化？', '对比上一步与本步的 RSS 及次缺页读数。'],
    write_all: ['把全部页写满 1 以后，父进程的 RSS 和 PSS 是否相等？', '此时尚未 fork，核对独占映射下的 RSS 与 PSS。'],
    fork_shared: [`刚 fork 完，父子各看到 ${kib(sample?.rss_kib ?? mib * 1024)} 的 RSS，为什么父子 PSS 合计不是 ${rssDoubled}？`,
      hasPairPfn ? '对照下方 PSS 分摊算式与父子同址 PFN 矩阵。' : '对照下方 RSS、PSS 分摊算式与 smaps 原文（当前记录无可见 PFN）。'],
    child_write: fraction === '0'
      ? ['这一组子进程未改写任何页，父子 PSS 合计与共享状态有没有变化？',
        hasPairPfn ? '核对下方 PSS 合计与父子抽样页 PFN 是否保持一致。' : '核对下方 PSS 合计与父子 smaps 读数。']
      : [`子进程按 ${fraction} 改写部分页后，Linux 会复制整块 ${mib} MiB，还是只复制被改写的页？`,
        hasPairPfn ? '对照下方父子 PSS 合计与抽样页 PFN 矩阵（区分分裂与共享）。' : '对照下方父子 RSS、PSS 合计与读回校验和。'],
    child_write_quarter: ['子进程只改写 1/4 的页后，Linux 会复制整块区域，还是只复制被改写的页？',
      hasPairPfn ? '对照下方父子 PSS 合计与抽样页 PFN 矩阵。' : '对照下方父子 RSS、PSS 合计与读回校验和。']
  };
  const cowPrompt = sample ? renderStepPrompt(...(cowPrompts[sample.phase] || [])) : '';

  function cowStepTakeaway() {
    if (!sample) return '';
    if (readGuard.caseBlocked || pairGuard.caseBlocked) {
      return renderStepTakeaway(
        '当前案例校验未通过或后端诊断为证据不足，本步仅展示原始读数，不作为共享零页或写时复制的确认结论。',
        '展开下方原始 smaps / pagemap 与诊断详情核对异常原因。'
      );
    }
    const pfnSharedNote = hasPairPfn && pairGuard.confirmed ? '，且抽样页父子 PFN 逐一相同' : '';
    const pfnChildNote = hasPairPfn && pairGuard.confirmed
      ? (fraction === '0' ? '，抽样页父子 PFN 仍保持一致' : '，抽样页中被改写页 PFN 已分裂、未改写页继续共享')
      : '';
    const map = {
      untouched: [`刚建好映射尚未读写，目标映射 Size 为 ${kib(sample.size_kib)}，物理驻留 RSS 为 ${kib(sample.rss_kib)}。`,
        '点下一步：看父进程逐页只读一遍后，RSS 和次缺页如何变化。'],
      read_all: [readGuard.confirmed
        ? `本步发生 ${sample.action_minor} 次次缺页，RSS 仍为 ${kib(sample.rss_kib)}，且页表抽样确认各只读页共用同一共享零页物理帧。`
        : readGuard.finding?.confidence === 'probable'
          ? `本步发生 ${sample.action_minor} 次次缺页，目标映射 RSS 为 ${kib(sample.rss_kib)}；现象与共享零页机制相符，但缺少可见 PFN 直接证据（标为可能原因）。`
          : `本步发生 ${sample.action_minor} 次次缺页，目标映射 RSS 为 ${kib(sample.rss_kib)}；当前记录未确认共享零页，请结合下方页表读数与原始日志核对。`,
      '点下一步：父进程开始每隔 4 页写入 1，观察写入后 RSS 如何变化。'],
      write_quarter: [`每隔 4 页写入后，目标映射 RSS 为 ${kib(sample.rss_kib)}（本步次缺页 ${sample.action_minor} 次）。`,
        '点下一步：写遍其余各页，观察全部驻留后的 RSS 与 PSS。'],
      write_all: [`全部页写完 1 后，父进程 RSS 为 ${kib(sample.rss_kib)}、PSS 为 ${kib(sample.pss_kib)}。`,
        '点下一步：调用 fork()，观察父子进程共享同一映射时的 RSS 与 PSS。'],
      fork_shared: sample.role === 'parent'
        ? [`刚 fork 完，父进程 RSS ${kib(sample.rss_kib)}、PSS ${kib(sample.pss_kib)}（父子 PSS 合计 ${totalPssText}${pfnSharedNote}）。`,
          '点下一步：切到子进程视角核对对侧读数。']
        : [`子进程视角 RSS ${kib(sample.rss_kib)}、PSS ${kib(sample.pss_kib)}（父子 PSS 合计 ${totalPssText}${pfnSharedNote}）。`,
          '点下一步：进入子进程改写阶段，对照改写后的 PSS 与共享变化。'],
      child_write: sample.role === 'parent'
        ? [`父进程未改写，当前 RSS ${kib(sample.rss_kib)}、PSS ${kib(sample.pss_kib)}（父子 PSS 合计 ${totalPssText}${pfnChildNote}）。`,
          '点下一步：切到子进程视角查看对侧读数与值校验。']
        : [`${fraction === '0' ? '零改写对照下' : `子进程改写 ${fraction} 后`}，子进程 RSS ${kib(sample.rss_kib)}、PSS ${kib(sample.pss_kib)}，父子 PSS 合计 ${totalPssText}${pfnChildNote}。`,
          '可以改下方改写比例复做对照，或进入透明大页 THP 实验。'],
      child_write_quarter: [`子进程改写 1/4 后，当前 RSS ${kib(sample.rss_kib)}、PSS ${kib(sample.pss_kib)}，父子 PSS 合计 ${totalPssText}${pfnChildNote}。`,
        '可以切换下方改写比例复做对照，或进入透明大页 THP 实验。']
    };
    const nextPhase = samples[state.phase + 1]?.phase;
    const question = nextPhase !== sample.phase ? cowPrompts[nextPhase]?.[0] : null;
    return renderStepTakeaway(map[sample.phase]?.[0], question ? '下一步先猜：' + question : map[sample.phase]?.[1]);
  }
  const cowTakeaway = cowStepTakeaway();
  const isForked = sample && (sample.phase === 'fork_shared' || sample.phase.startsWith('child_write'));
  const cowCodeTrace = buildCodeTrace('cow', sample?.phase || 'untouched', {
    mib: c.parameters.mib, fraction, role: sample?.role || 'parent'
  });
  const cowCodePanel = renderCodeTracePanel(cowCodeTrace);
  const cowWatchMap = {
    untouched: '只画了虚拟映射范围，物理 RSS 尚未分配',
    read_all: '只读一遍发生缺页，但物理 RSS 未涨（指向共享零页）',
    write_quarter: '首次写入触发独立分配清零物理页，RSS 上涨',
    write_all: '写满全区，独占状态下 RSS 等于 PSS',
    fork_shared: '刚 fork 后父子各自 RSS 相等，但共享使每人 PSS 只算一半',
    child_write: fraction === '0' ? '零改写下物理页完全不复制，父子继续共享' : `只复制被改写的 ${fraction} 页，未写页仍共享`,
    child_write_quarter: '只复制被改写的 1/4 页，未改写页保持共享'
  };
  const cowSyncBanner = sample ? renderActionSyncBanner(
    cowCodeTrace,
    cowWatchMap[sample.phase] || '',
    sample.phase === 'fork_shared' || sample.phase.startsWith('child_write') || sample.phase.startsWith('write_')
  ) : '';
  const cowFlowVisual = (() => {
    if (!sample || !peer || pairGuard.caseBlocked) return '';
    if (sample.phase === 'fork_shared') {
      return `<div class="cow-flow-visual" role="note" aria-label="父子共享物理页流向">
        <div class="cow-flow-node"><strong>父进程页表</strong><span>RSS ${esc(kib(sample.rss_kib))}</span></div>
        <div class="cow-flow-mid is-shared"><b>只读共享同一批物理页框</b><small>PTE 标为只读 · 各算 ½ PSS (${esc(kib(sample.pss_kib))})</small></div>
        <div class="cow-flow-node"><strong>子进程页表</strong><span>RSS ${esc(kib(peer.rss_kib))}</span></div>
      </div>`;
    }
    if (sample.phase.startsWith('child_write')) {
      const zeroWrite = fraction === '0';
      return `<div class="cow-flow-visual" role="note" aria-label="改写后物理页共享与分裂">
        <div class="cow-flow-node"><strong>父进程（守住原页）</strong><span>PSS ${esc(kib(sample.role === 'parent' ? sample.pss_kib : peer.pss_kib))}</span></div>
        <div class="cow-flow-mid ${zeroWrite ? 'is-shared' : 'is-split'}">
          <b>${zeroWrite ? '未改写 · 整段继续共享' : `写时复制：只把被改写页 (${esc(fraction)}) 拷出新物理页`}</b>
          <small>${zeroWrite ? `父子合计 PSS ${esc(totalPssText)}` : `未写页仍共占 1 份 · 父子合计 PSS ${esc(totalPssText)}`}</small>
        </div>
        <div class="cow-flow-node"><strong>子进程（${zeroWrite ? '未改写' : '部分独占新页'}）</strong><span>PSS ${esc(kib(sample.role === 'child' ? sample.pss_kib : peer.pss_kib))}</span></div>
      </div>`;
    }
    return '';
  })();
  $('#content').innerHTML = `<section class="seq-reading focused-lesson"><header class="focus-intro"><small class="question-kicker">拓展实验 · 写时复制</small>
    <h1>fork 之后，哪些物理页会“分家”复制？</h1>
    <p>父进程先写满 ${esc(c.parameters.mib)} MiB，fork 后看子进程${fraction === '0' ? '一页不改' : '只改写 ' + esc(fraction) + ' 的页'}。跟着父子各自的 PSS 和页帧号（PFN），亲眼见证写时复制（COW）如何省下内存！</p>
    ${renderOriginalLabBrief('cow', { mib: c.parameters.mib, fraction })}</header>
    ${sample ? stepNavigation(steps.map(st => st[0]), state.phase, 'data-course-step') : ''}
    <section class="seq-panel" id="sequence-result"><h2>${esc(selected?.[0] || '缺少采样')}</h2>
    ${renderCowContextBadges(sample, c.data?.cow)}
    ${cowPrompt}
    ${cowSyncBanner}
    ${cowCodePanel}
    ${sample ? sampleReadings(readings) + cowFlowVisual + pssFormula + renderCowPagemapPanel(sample, peer, c.data?.cow, { caseRecord: c, findings: state.report?.diagnosis?.findings }) + `<details class="secondary-fold mechanism-fold"><summary>展开本步详细文字讲解（程序 / 内核 / 实测）</summary>${stepExplanation(...selected.slice(1))}</details>` : missingReading()}
    ${sample ? `<details class="secondary-fold"><summary>${isForked ? '找出父子进程各分摊多少内存' : '核对父进程的驻留量和页表'}</summary>
      <p class="raw-guide">可点下方按钮核对本进程 <code>smaps</code>（Rss / Pss / Private_Dirty）与 <code>pagemap</code> 页帧号。</p>
      <div class="raw-links">${evidenceButtons(c, {phase: sample.phase, role: sample.role, stepLabel: selected[0], labels: {smaps: '找 RSS、PSS 和私有脏页（smaps）', pagemap: '找当前进程的页帧号（pagemap）', jsonl: '核对当前进程读数（JSONL）'}}, ['jsonl','smaps','pagemap','stderr'])}</div></details>` : ''}
    ${state.phase === steps.length - 1 || !sample ? lessonPractice('lesson-cow', '再跑一次，比较父子 PSS', observation, settings, `选好比例后点按钮，将在${runTargetLabel()}实跑 1 组新的 COW 父子进程（约数秒）；如果一直停在这一步，跑完会自动切到新记录并与本次父子 PSS 对照`) : ''}
    ${cowTakeaway}
    ${sample ? stepControls(state.phase, steps.length, '<a class="btn-link primary" href="/#topic=thp">继续 THP · 比较大页占用 →</a>') : ''}</section></section>`;
}

export { renderTHP, renderBaseline };
