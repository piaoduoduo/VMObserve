import { $, state, labels, url, esc, api, kib, friendlyDistro, friendlyTime, highlightSyscallLine, canCollect, sequenceBlocker, replayOriginLabel, demandCollectionMode } from './ui.js';
import { renderEvidence } from './evidence-view.js';
import { attachReplayFlow } from './experiment-flow.js';
import { renderReplayNotes } from './replay-notes.js';
import { renderReplayComparison } from './replay-comparison.js';
import { renderSequence, locateSequencePointer, parseMmapCall, groupBlocksIntoRegions, sharedPointerRegion } from './sequence-view.js';
import { renderCourse, renderGroup3, renderGroup4, renderLayout } from './course-views.js';
import { renderBaseline, renderTHP } from './memory-views.js';
import { directory, currentLab, viewCases, demandCaseIndex, markLab, renderHome, renderTaskDirectory, renderSystems, showLab, newestReplay } from './curriculum.js';

const integrityPanel = $('.manifest');

function error(message) {
  $('#error').hidden = !message;
  $('#error').textContent = message || '';
}

const topics = {
  sequence: '连续三次 malloc',
  group3: '链接对比与栈溢出',
  group4: '进程、线程与同步',
  systems: '同步、文件与设备',
  layout: '程序地址都在哪',
  course: '按需分配',
  baseline: '写时复制 COW',
  thp: '透明大页 THP',
  evidence: '原始记录'
};

function supports(r, tab) {
  const suites = r?.suites || [];
  if (tab === 'systems') return suites.some(s => s === 'sync' || s === 'io');
  if (tab === 'group4') return suites.some(s => s.startsWith('g4-'));
  if (tab === 'group3') return suites.some(s => ['link-dynamic', 'link-static', 'demand512', 'stack'].includes(s));
  return tab === 'evidence' || suites.includes(tab);
}

function topicFor(r) {
  return ['sequence', 'group4', 'group3', 'layout', 'course', 'baseline', 'thp', 'systems'].find(t => supports(r, t)) || 'evidence';
}

function setDrawer(open) {
  const drawer = $('#runs-drawer');
  const backdrop = $('#drawer-backdrop');
  const toggle = $('#toggle-runs');
  if (!drawer) return;
  drawer.hidden = !open;
  backdrop.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (open) {
    history();
    requestAnimationFrame(() => {
      const active = $('#runs .run-row[aria-current="true"]');
      if (active) active.scrollIntoView({ block: 'nearest' });
    });
  }
}

function chooseTopic(tab) {
  ensureReplayChrome();
  state.tab = tab;
  state.selected = 0;
  state.phase = 0;
  if (tab === 'baseline' || tab === 'thp') {
    const example = state.runs.find(r => r.group === 'example' && supports(r, tab) && r.data_origin === 'real_execution' && r.status === 'completed' && !r.environment_issue);
    if (example) return select(example.id, false, {tab});
  }
  const filter = $('#environment').value;
  const current = state.runs.find(r => r.id === state.id);
  const match = state.runs.find(r => supports(r, tab) && r.status === 'completed' && !r.environment_issue && (filter === 'all' || r.group === filter))
    || state.runs.find(r => supports(r, tab) && (filter === 'all' || r.group === filter))
    || state.runs.find(r => supports(r, tab));
  if ((!current || !supports(current, tab)) && match) return select(match.id);
  if (!current && state.runs.length) return select(state.runs[0].id);
  render();
  jobUI();
}

function sortedRuns(runs) {
  const rank = (r) => (r.group === 'example' ? 0 : r.group === 'openeuler' ? 1 : 2);
  return [...runs].sort((a, b) => {
    const aHasTab = supports(a, state.tab) ? 0 : 1;
    const bHasTab = supports(b, state.tab) ? 0 : 1;
    return aHasTab - bHasTab || rank(a) - rank(b) || b.run_id.localeCompare(a.run_id);
  });
}

function partitionEssentialRuns(items) {
  // 每个实验分组默认只展示最低需要的核心记录：当前正在看的记录 + 各环境/条件最新 1 份代表样例；其余收进“更多历史记录”
  const primary = [];
  const extra = [];
  const seenKeys = new Set();
  for (const r of items) {
    const isCurrent = r.id === state.id;
    const isExample = r.group === 'example';
    const envKey = `${r.group === 'example' ? 'example' : 'local'}::${friendlyDistro(r.distribution)}::${r.execution_context || ''}`;
    if (isCurrent) {
      primary.push(r);
      seenKeys.add(envKey);
    } else if (isExample && !seenKeys.has(envKey) && primary.length < 3) {
      primary.push(r);
      seenKeys.add(envKey);
    } else if (!isExample && !seenKeys.has('latest-live') && primary.length < 3) {
      // 若无内置样例覆盖或刚跑了最新本机实测，仅保留最新 1 份
      if (!items.some(x => x.group === 'example') || primary.length < 2) {
        primary.push(r);
        seenKeys.add('latest-live');
      } else {
        extra.push(r);
      }
    } else {
      extra.push(r);
    }
  }
  return { primary, extra };
}

function history() {
  const filter = $('#environment').value;
  const list = sortedRuns(state.runs).filter(r => filter === 'all' || r.group === filter);
  if (!list.length) {
    $('#runs').innerHTML = '<p class="history-empty">当前筛选下没有记录。</p>';
    return;
  }
  const renderRow = (r, compatible) => {
    const tag = {example: '内置样例 · ', external: '外部记录 · '}[r.group] || '';
    const distro = friendlyDistro(r.distribution);
    const time = friendlyTime(r.run_id, true);
    const statusText = labels[r.status] || r.status;
    return `<button class="run-row${compatible ? '' : ' run-other'}" data-run="${esc(r.id)}" aria-current="${r.id === state.id}">
      <strong>${esc(tag + distro)}</strong>
      <span>${esc(time)} · ${r.count} 组 · ${esc(statusText)}</span>
    </button>`;
  };
  const renderGroup = (label, items, compatible, openByDefault) => {
    const { primary, extra } = partitionEssentialRuns(items);
    const countText = extra.length ? `${primary.length} 份核心 · 共 ${items.length} 份` : `${items.length} 份`;
    return `<details class="run-group${compatible ? '' : ' is-other'}"${openByDefault ? ' open' : ''}>
      <summary><strong>${esc(label)}</strong><span>${countText}</span></summary>
      <div class="run-group-list">
        ${primary.map(r => renderRow(r, compatible)).join('')}
        ${extra.length ? `<details class="run-more"><summary>更多历史记录（${extra.length} 份）</summary>
          <div class="run-group-list">${extra.map(r => renderRow(r, compatible)).join('')}</div>
        </details>` : ''}
      </div>
    </details>`;
  };

  const currentTabName = topics[state.tab] || '当前实验';
  const matched = list.filter(r => supports(r, state.tab));
  const others = list.filter(r => !supports(r, state.tab));

  const sections = [];
  if (matched.length) {
    sections.push(renderGroup(currentTabName, matched, true, true));
  }

  // 其余记录按实验类型分组折叠，避免长列表干扰查找
  const byCategory = new Map();
  for (const r of others) {
    const key = topicFor(r);
    const label = topics[key] || '其他实验';
    if (!byCategory.has(label)) byCategory.set(label, []);
    byCategory.get(label).push(r);
  }
  for (const [label, items] of byCategory) {
    const hasActive = items.some(r => r.id === state.id);
    sections.push(renderGroup(label, items, false, hasActive));
  }
  $('#runs').innerHTML = sections.join('');
}

function linkedPosition() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const index = (key, fallback = 0) => {
    const raw = hash.get(key);
    return raw !== null && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : fallback;
  };
  return {
    id: hash.get('run'),
    tab: hash.get('topic'),
    selected: index('case', 0),
    phase: index('step', null),
    page: index('page', null)
  };
}

function savePosition() {
  if (!state.id) return;
  const hash = new URLSearchParams({ run: state.id, topic: state.tab });
  if (state.selected) hash.set('case', state.selected);
  if ($('#phase, [data-course-step], [data-sequence-step]')) hash.set('step', state.phase);
  if ($('#demand-page-tracker') && state.trackedPage !== null) hash.set('page', state.trackedPage);
  const next = '#' + hash;
  if (location.hash !== next) window.history.replaceState(null, '', next);
}

async function copyPosition() {
  savePosition();
  const link = location.href;
  try {
    await navigator.clipboard.writeText(link);
    $('#copy-status').textContent = '已复制链接';
    $('#copy-replay').textContent = '已复制链接';
  } catch {
    dialog('复制当前步骤链接', `<p class="detail-copy">把下面这行链接发给同学，打开后就会直接定位到你现在看的实验和这一步：</p><input id="replay-link" aria-label="分享链接" readonly value="${esc(link)}">`);
    $('#replay-link').select();
  }
}

async function refresh() {
  state.runs = await api('/api/runs');
  history();
  if (state.id) return;
  const pos = linkedPosition();
  if (pos.id) return select(pos.id, true, pos);
  if (Object.hasOwn(topics, pos.tab)) return chooseTopic(pos.tab);
  const preferred = state.runs.find(r => r.group === 'example' && supports(r, 'sequence') && r.status === 'completed' && !r.environment_issue)
    || state.runs.find(r => supports(r, 'sequence') && r.status === 'completed')
    || state.runs[0];
  if (preferred) return select(preferred.id, true);
  $('#content').innerHTML = '<p class="empty">' + (canCollect(state.config)
    ? '还没有实验记录。可以从侧栏采集新数据。' : '还没有实验记录。可在 Linux 采集后，把完整运行目录交给本机回放。') + '</p>';
}

let selectionRequest = 0, evidenceRequest = 0;

async function select(id, follow = false, pos = {}) {
  const request = ++selectionRequest;
  evidenceRequest++;
  const record = state.runs.find(r => r.id === id);
  if (Object.hasOwn(topics, pos.tab)) state.tab = pos.tab;
  else if (follow && !supports(record, state.tab)) state.tab = topicFor(record);
  state.id = id;
  state.report = null;
  state.selected = pos.selected ?? 0;
  state.phase = pos.phase ?? 0;
  state.trackedPage = pos.page ?? null;
  error('');
  history();
  setDrawer(false);
  $('#copy-replay').disabled = true;
  $('#copy-status').textContent = '';
  $('#copy-replay').textContent = '复制当前步骤链接';
  $('#mode').textContent = '正在读取记录';
  $('#metadata').textContent = '';
  integrityPanel.hidden = true;
  integrityPanel.open = false;
  $('#content').innerHTML = '<p class="empty">正在读取实验数据与映射记录…</p>';
  try {
    const report = await api(url('/api/report', { id }));
    if (request !== selectionRequest) return;
    state.report = report;
    render();
  } catch (e) {
    if (request !== selectionRequest) return;
    state.report = null;
    $('#mode').textContent = '读取记录失败';
    $('#content').textContent = record ? '打不开这份记录的文件。' : '当前工作台找不到链接里的那份记录，请点上方“换一份数据”改选其他记录。';
    error(e.message);
  }
}

$('#toggle-runs').addEventListener('click', () => setDrawer($('#runs-drawer').hidden));
$('#close-drawer').addEventListener('click', () => setDrawer(false));
$('#drawer-backdrop').addEventListener('click', () => setDrawer(false));
$('#copy-replay').addEventListener('click', copyPosition);

let replayStarted = false;
const busyJob = job => ['running', 'cancelling', 'recovering', 'cleanup_pending'].includes(job?.status);
let serviceDisconnected = false;
function ensureReplayChrome() {
  document.body.classList.remove('course-reading');
  if (!replayStarted) {
    replayStarted = true;
    $('#run').title = `采集目标：${state.config?.executor || '默认环境'}`;
    jobUI();
    api('/api/job').then(j => { state.job = j; jobUI(); }).catch(() => {});
    setInterval(async () => {
      if (document.body.classList.contains('course-reading')) return;
      try {
        state.job = await api('/api/job');
        if (serviceDisconnected) {
          state.config = await api('/api/config');
          serviceDisconnected = false;
          error('');
        }
        jobUI();
        if (activeJobId && state.job?.id === activeJobId && !busyJob(state.job) && handledJobId !== activeJobId) {
          handledJobId = activeJobId;
          const finished = state.job;
          if (['completed', 'completed_with_deviations'].includes(finished.status)) {
            for (const id of finished.new_run_ids || []) state.sessionRuns.add(id);
          }
          if (finished.mode === 'sequence' && state.sequenceTrial?.jobId === finished.id) {
            await finishAddressTrial(state.sequenceTrial, finished);
            return;
          }
          if (state.lessonTrial?.jobId === finished.id) {
            await finishLessonTrial(state.lessonTrial, finished);
            return;
          }
          await refresh();
          if (!['completed', 'completed_with_deviations'].includes(finished.status)) return;
          const id = finished.new_run_ids?.[0];
          if (id) {
            const selected = state.report && viewCases(state.report.cases, state.tab, c => c.suite)[state.selected];
            const record = state.runs.find(r => r.id === id);
            if (record && selected?.parameters?.thp_advice && finished.mode.startsWith('demand512-thp')) {
              if (finished.parent !== state.id || finished.status === 'failed') return;
              const index = demandCaseIndex(record.case_keys, selected.parameters);
              if (index >= 0) await select(id, false, {tab: 'group3', selected: index, phase: state.phase});
              return;
            }
            const index = record && selected
              ? viewCases(record.case_keys, state.tab, key => key[0]).findIndex(([suite, lab]) => suite === selected.suite && (!lab || lab === selected.parameters?.lab))
              : -1;
            await select(id, true, index >= 0 ? { tab: state.tab, selected: index } : {});
          }
        }
      } catch (e) {
        serviceDisconnected = true;
        jobUI();
        error('本地服务连接已断开：' + e.message);
      }
    }, 1500);
  }
}

window.addEventListener('hashchange', () => {
  const lab = location.pathname.startsWith('/labs/') ? location.pathname.slice(6) : null;
  if (lab !== null) return;
  const pos = linkedPosition();
  if (!location.hash && state.config) {
    state.id = null;
    renderHome();
    return;
  }
  if (pos.id && state.config) {
    if (!state.runs.length) return startReplay().catch(e => error(e.message));
    ensureReplayChrome();
    select(pos.id, true, pos);
  }
  else if (Object.hasOwn(topics, pos.tab) && state.config) {
    if (state.runs.length) { ensureReplayChrome(); chooseTopic(pos.tab); }
    else startReplay().catch(e => error(e.message));
  }
});

const envLabels = {
  cross_environment: '跨环境对照',
  matched_conditions: '同环境复验',
  unknown: '早期复验记录'
};

const views = {
  sequence: renderSequence,
  layout: renderLayout,
  course: renderCourse,
  group3: renderGroup3,
  group4: renderGroup4,
  systems: renderSystems,
  baseline: renderBaseline,
  thp: renderTHP,
  evidence: renderEvidence
};

function render() {
  const r = state.report;
  if (!r) return;
  const env = r.environment || {};
  const distro = friendlyDistro(env.distribution?.PRETTY_NAME || env.system);
  const kernel = (env.kernel || '未知').split('-')[0];
  const prefix = replayOriginLabel(r) + ' · ';
  $('#mode').textContent = `${prefix}${distro}`;
  $('#sequence-source').textContent = $('#mode').textContent;
  $('#metadata').textContent = `内核 ${kernel} · ${friendlyTime(r.run_id)} · ${labels[r.status] || r.status}`;
  const rel = r.related_run;
  if (rel) $('#metadata').textContent += ' · ' + (envLabels[rel.environment_comparison?.status] || '早期复验');

  $('#page-title').hidden = true;
  views[state.tab]();
  const focused = state.tab === 'sequence' || !!$('.focused-lesson');
  integrityPanel.hidden = focused;
  if (r.integrity.status === 'verified') {
    $('#integrity').textContent = '采样文件和源码的 SHA-256 与保存时一致。';
  } else if (r.integrity.status === 'legacy_partial') {
    $('#integrity').textContent = '这是早期版本保存的记录，采样日志格式检查通过。';
  } else {
    $('#integrity').textContent = '本轮有文件未通过校验，具体文件和原因见下方明细。';
  }

  if (!focused) {
    $('#manifest').textContent = JSON.stringify({ source_sha256: r.sources, artifact_sha256: state.tab === 'evidence' ? r.artifacts : undefined, integrity_errors: r.integrity.errors, related_run: r.related_run }, null, 2);
  }

  if (!focused && r.integrity.status === 'failed') {
    const notice = document.createElement('p');
    notice.className = 'integrity-warning';
    notice.setAttribute('role', 'alert');
    notice.textContent = '部分原始文件核对未通过：' + r.integrity.errors[0] + '。去“原始记录”可查看各实验状态。';
    $('#content').prepend(notice);
  }
  const lab = currentLab(state.tab, r, state.selected);
  markLab(lab, state.tab);
  document.title = (lab ? '实验 ' + lab : topics[state.tab]) + ' · 重点任务可视化实验台';
  const selected = state.tab === 'group3' ? viewCases(r.cases, state.tab, item => item.suite)[state.selected] : null;
  const pairedDemand = selected?.suite === 'demand512' && Boolean(selected.parameters.thp_advice);
  const process = pairedDemand ? selected.parameters.process_thp : null;
  const singleMode = pairedDemand ? demandCollectionMode(selected.parameters)
    : { sequence: 'sequence', group3: 'group3', course: 'course' }[state.tab];
  $('#run').dataset.mode = singleMode || 'complete';
  $('#run').textContent = pairedDemand ? (process === 'disable' ? '重新采集进程禁用对照' : '重新采集三轮大页对照')
    : singleMode === 'group3' ? '重新采集第 3 组' : singleMode ? '重新采集本项实验' : '采集整套实验';
  savePosition();
  if (!focused) attachReplayFlow();
  renderReplayNotes();
  renderReplayComparison();
  evidenceRequest++;
  $('#copy-replay').disabled = false;
  $('#copy-status').textContent = '';
  $('#copy-replay').textContent = '复制当前步骤链接';
  jobUI();
}

const runModes = {
  'run-layout': 'layout',
  'run-sequence': 'sequence',
  'run-group3': 'group3',
  'run-demand-thp': 'demand512-thp',
  'run-group4': 'group4',
};

$('#content').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.trackPage !== undefined) return savePosition();
  if (b.hasAttribute('data-open-notes')) {
    const panel = $('#replay-notes');
    panel.open = true;
    const field = panel.querySelector('[data-note-field="observation"]');
    field.focus({preventScroll: true});
    field.scrollIntoView({block: 'center'});
    return;
  }
  if (b.dataset.lessonRun) return runLessonTrial(b);
  if (b.dataset.condition !== undefined) {
    const resetStep = Boolean(b.dataset.resetStep);
    state.selected = Number(b.dataset.condition);
    if (resetStep) state.phase = 0;
    render();
    const target = resetStep
      ? $('[data-condition][data-reset-step][aria-pressed="true"]')
      : $('[data-condition]:not([data-reset-step])[aria-pressed="true"]') || $('[data-condition][aria-pressed="true"]');
    target?.focus({preventScroll: true});
    return;
  }
  if (b.dataset.pointer && b.closest('.sequence-tutorial')) return locateSequencePointer(b);
  if (runModes[b.id]) return run(b.dataset.mode || runModes[b.id]);
  if (b.dataset.compareMerge) return compareMerge(b.dataset.compareMerge);
  if (b.dataset.raw) {
    return raw(b.dataset.raw, b.dataset.kind, {
      lineStart: b.dataset.lineStart ? Number(b.dataset.lineStart) : null,
      lineEnd: b.dataset.lineEnd ? Number(b.dataset.lineEnd) : null,
      phase: b.dataset.phase || null,
      role: b.dataset.role,
      recordKind: b.dataset.recordKind,
      occurrence: Number(b.dataset.occurrence || 0),
      count: b.dataset.count === undefined ? null : Number(b.dataset.count),
      vmaStarts: b.dataset.vmaStarts ? b.dataset.vmaStarts.split(',').filter(Boolean) : [],
      stepLabel: b.dataset.stepLabel || null
    });
  }
  if (b.dataset.selectCase !== undefined) {
    state.selected = Number(b.dataset.selectCase);
    if (state.tab !== 'sequence') state.phase = 0;
    render();
    const selection = document.querySelector(`[data-select-case="${state.selected}"]`);
    const details = selection?.closest('details');
    if (details) details.open = true;
    selection?.focus({ preventScroll: true });
    return;
  }
  const step = b.dataset.courseStep ?? b.dataset.sequenceStep;
  if (step !== undefined) {
    const direction = b.dataset.replayDirection;
    state.phase = Number(step);
    render();
    if (direction) {
      const dock = $('.seq-navigation');
      const panel = $('#sequence-result') || $('#content .seq-panel');
      if (dock && panel) {
        const rect = panel.getBoundingClientRect();
        // 仅当整个实验面板已离开当前视野时才回滚到顶部，让用户盯着中部的页卡/比例图也能原地翻步
        if (rect.bottom < 120 || rect.top >= dock.getBoundingClientRect().top) {
          panel.scrollIntoView({ block: 'start' });
        }
      }
      const target = dock?.querySelector(`[data-replay-direction="${direction}"]:not(:disabled)`)
        || dock?.querySelector('.primary:not(:disabled)') || dock?.querySelector('button:not(:disabled)');
      target?.focus({ preventScroll: true });
    } else {
      $('.seq-steps [aria-current="step"]')?.focus({ preventScroll: true });
    }
    return;
  }
  if (b.id === 'view-raw') $('#raw-links').hidden = !$('#raw-links').hidden;

});

$('#content').addEventListener('change', ({ target: t }) => {
  if (t.id === 'group4-task') state.group4Task = t.value;
  if (t.id === 'case-select') {
    const position = Number(t.value);
    const list = viewCases(state.report?.cases || [], state.tab, item => item.suite);
    const keepDemandStep = state.tab === 'group3'
      && list[state.selected]?.suite === 'demand512' && list[state.selected]?.parameters?.thp_advice
      && list[position]?.suite === 'demand512' && list[position]?.parameters?.thp_advice;
    state.selected = position;
    if (!keepDemandStep) state.phase = 0;
    render();
  }
});

$('#content').addEventListener('input', ({ target: t }) => {
  if (t.id === 'phase') { state.phase = Number(t.value); render(); }
});

function dialog(title, html) {
  $('#dialog-title').textContent = title;
  $('#dialog-body').innerHTML = html;
  $('#raw-dialog').showModal();
}

function extractSmapsSection(lines, phase, vmaStart) {
  const bIdx = lines.findIndex(l => l.includes(`BEGIN phase=${phase}`));
  if (bIdx < 0) return null;
  const eIdx = lines.findIndex((l, i) => i > bIdx && l.trim() === 'END');
  const limit = eIdx > bIdx ? eIdx : lines.length;
  const norm = s => s.toLowerCase().replace(/^0+/, '') || '0';
  const target = norm(vmaStart);
  const headIdx = lines.findIndex((l, i) => {
    if (i <= bIdx || i >= limit) return false;
    const m = /^([0-9a-fA-F]+)-[0-9a-fA-F]+\s/.exec(l);
    return m && norm(m[1]) === target;
  });
  if (headIdx < 0) return null;
  let endIdx = headIdx + 1;
  while (endIdx < limit && !/^[0-9a-fA-F]+-[0-9a-fA-F]+\s/.test(lines[endIdx])) endIdx++;
  return { startLine: headIdx + 1, endLine: endIdx, text: lines.slice(headIdx, endIdx).map((l, i) => `L${headIdx + 1 + i}  ${l}`).join('\n') };
}

function formatSmapsLine(lineText) {
  const escaped = esc(lineText);
  return escaped.replace(/^((?:L\d+\s+)?[0-9a-fA-F]+-[0-9a-fA-F]+\s+\S+.*)$/, '<strong>$1</strong>')
    .replace(/\b(Size|Rss|Pss):\s*(\d+\s*kB)/g, '<span class="smaps-metric">$1: $2</span>');
}

function formatHighlightedRaw(text, kind, opts = {}) {
  const lines = text.split('\n');
  let start = opts.lineStart;
  let end = opts.lineEnd;
  let notice = '';

  const formatBlock = (arr, offset) => arr.map((l, i) => {
    const lineText = `L${offset + i}  ${l}`;
    if (kind === 'syscalls') return highlightSyscallLine(lineText);
    if (kind === 'smaps') return formatSmapsLine(lineText);
    return esc(lineText);
  }).join('\n');

  if ((kind === 'jsonl' || kind === 'pagemap') && (opts.phase || opts.recordKind)) {
    const expectedKind = kind === 'pagemap' ? 'pagemap' : 'sample';
    const index = lines.findIndex(line => {
      if (!line.trim()) return false;
      try {
        const event = JSON.parse(line);
        if (opts.recordKind) return event.kind === opts.recordKind;
        return event.kind === expectedKind && event.phase === opts.phase &&
          (!opts.role || event.role === opts.role) && (kind === 'pagemap' || opts.count == null || event.count === opts.count);
      } catch { return false; }
    });
    if (index >= 0) start = end = index + 1;
  }
  if (!start && opts.phase && kind === 'smaps') {
    let occurrence = opts.occurrence || 0;
    const bIdx = lines.findIndex(l => l.includes(`BEGIN phase=${opts.phase} `) && (!opts.role || l.includes(`role=${opts.role} `)) && occurrence-- === 0);
    const eIdx = bIdx >= 0 ? lines.findIndex((l, i) => i > bIdx && (l.trim() === 'END' || l.includes(`END phase=${opts.phase}`))) : -1;
    if (bIdx >= 0) {
      const snapEnd = eIdx > bIdx ? eIdx : Math.min(lines.length - 1, bIdx + 500);
      if (kind === 'smaps' && opts.vmaStarts?.length) {
        const norm = s => s.toLowerCase().replace(/^0+/, '') || '0';
        const ranges = [];
        opts.vmaStarts.forEach((vs, rank) => {
          const t = norm(vs);
          const hIdx = lines.findIndex((l, i) => {
            if (i <= bIdx || i >= snapEnd) return false;
            const m = /^([0-9a-fA-F]+)-[0-9a-fA-F]+\s/.exec(l);
            return m && norm(m[1]) === t;
          });
          if (hIdx >= 0) {
            let stopIdx = hIdx + 1;
            while (stopIdx < snapEnd && !/^[0-9a-fA-F]+-[0-9a-fA-F]+\s/.test(lines[stopIdx])) stopIdx++;
            ranges.push({ from: hIdx, to: stopIdx - 1, primary: rank === 0, header: lines[hIdx].split(/\s+/)[0] });
          }
        });
        if (ranges.length) {
          ranges.sort((a, b) => a.from - b.from);
          const primary = ranges.find(r => r.primary) || ranges[0];
          const firstRow = Math.max(0, ranges[0].from - 2);
          const lastRow = Math.min(lines.length - 1, ranges[ranges.length - 1].to + 2);
          const excerptChunks = [];
          let cursor = firstRow;
          ranges.forEach(rg => {
            if (rg.from > cursor) excerptChunks.push(`<span>${formatBlock(lines.slice(cursor, rg.from), cursor + 1)}\n</span>`);
            const blockHtml = formatBlock(lines.slice(rg.from, rg.to + 1), rg.from + 1);
            excerptChunks.push(rg.primary ? `<mark id="raw-focus" class="raw-focus">${blockHtml}</mark>` : `<mark class="raw-focus-secondary">${blockHtml}</mark>`);
            cursor = rg.to + 1;
            if (cursor <= lastRow) excerptChunks.push('\n');
          });
          if (cursor <= lastRow) excerptChunks.push(`<span>${formatBlock(lines.slice(cursor, lastRow + 1), cursor + 1)}</span>`);
          const fullFold = lines.length > (lastRow - firstRow + 1)
            ? `<details class="raw-full-fold"><summary>展开完整原始快照（共 ${lines.length} 行，看其余进程映射）</summary><pre class="raw-pre raw-code-${esc(kind)}">${formatBlock(lines, 1)}</pre></details>`
            : '';
          notice = `<div class="raw-locate-banner">已为你在<strong>「${esc(opts.stepLabel || '当前步骤')}」</strong>挑出目标映射 <code>${esc(primary.header)}</code>（第 ${primary.from + 1}–${primary.to + 1} 行），只留核心区间防眼花。</div>`;
          return `${notice}<pre class="raw-pre raw-code-${esc(kind)}">${excerptChunks.join('')}</pre>${fullFold}`;
        }
      }
      start = bIdx + 1;
      end = eIdx >= bIdx ? eIdx + 1 : Math.min(lines.length, start + 40);
    }
  }

  if (start && end && start >= 1 && start <= lines.length) {
    const safeEnd = Math.min(lines.length, Math.max(start, end));
    const ctxStart = Math.max(1, start - 4);
    const ctxEnd = Math.min(lines.length, safeEnd + 4);
    const before = formatBlock(lines.slice(ctxStart - 1, start - 1), ctxStart);
    const focus = formatBlock(lines.slice(start - 1, safeEnd), start);
    const after = formatBlock(lines.slice(safeEnd, ctxEnd), safeEnd + 1);
    const hasMore = ctxStart > 1 || ctxEnd < lines.length;
    const fullBefore = formatBlock(lines.slice(0, start - 1), 1);
    const fullAfter = formatBlock(lines.slice(safeEnd), safeEnd + 1);
    const fullFold = hasMore
      ? `<details class="raw-full-fold"><summary>展开完整原始记录（共 ${lines.length} 行，含其余步骤上下文）</summary><pre class="raw-pre raw-code-${esc(kind)}">${fullBefore ? `<span>${fullBefore}\n</span>` : ''}<mark class="raw-focus">${focus}</mark>${fullAfter ? `<span>\n${fullAfter}</span>` : ''}</pre></details>`
      : '';
    notice = `<div class="raw-locate-banner">已为你在<strong>「${esc(opts.stepLabel || '当前步骤')}」</strong>聚焦第 ${start}–${safeEnd} 行（高亮部分${hasMore ? '，含前后各 4 行上下文' : ''}）。</div>`;
    return `${notice}<pre class="raw-pre raw-code-${esc(kind)}">${before ? `<span>${before}\n</span>` : ''}<mark id="raw-focus" class="raw-focus">${focus}</mark>${after ? `<span>\n${after}</span>` : ''}</pre>${fullFold}`;
  }

  return `<pre class="raw-pre raw-code-${esc(kind)}">${formatBlock(lines, 1)}</pre>`;
}

async function compareMerge(caseId) {
  const request = ++evidenceRequest;
  const c = state.report?.cases.find(item => item.id === caseId);
  if (!c?.data) return;
  try {
    const res = await fetch(url('/api/evidence', { id: state.id, case: caseId, kind: 'smaps' }));
    const smapsText = await res.text();
    if (request !== evidenceRequest) return;
    if (!res.ok) throw new Error(smapsText);
    const lines = smapsText.split('\n');
    const s2 = c.data.samples[2], s3 = c.data.samples[3];
    const r2 = groupBlocksIntoRegions(s2).find(r => r.blocks.some(b => b.num === 2 && b.containsPointer));
    const r3 = sharedPointerRegion(groupBlocksIntoRegions(s3));
    const mmap2 = parseMmapCall(c.data.actions[1]);
    const mmap3 = parseMmapCall(c.data.actions[2]);
    const sec2 = r2 ? extractSmapsSection(lines, s2.phase, r2.start) : null;
    const sec3 = r3 ? extractSmapsSection(lines, s3.phase, r3.start) : null;
    const thirdBelow = mmap3.endHex === mmap2.startHex;
    const boundary = thirdBelow ? mmap2.startHex : mmap3.startHex;
    const html = `
      <div class="raw-locate-banner">p${thirdBelow ? 3 : 2} 对应的 mmap 区间终点，正好接上 p${thirdBelow ? 2 : 3} 对应的区间起点 <code>0x${esc(boundary)}</code>。对照两份 smaps，看哪一侧的边界变了。</div>
      <div class="compare-grid">
        <article class="compare-col">
          <div class="compare-col-head"><span class="step-badge">第 3 步 · 申请 256 KiB 后</span><strong>虚拟 ${kib(r2?.size_kib)} · 已驻留物理内存 ${kib(r2?.rss_kib)}</strong></div>
          <p class="detail-copy">系统调用（L${esc(mmap2?.line)}）：<code>mmap(..., ${esc(mmap2?.bytes)}, ...) = 0x${esc(mmap2?.startHex)}</code></p>
          <pre class="raw-pre raw-code-smaps">${sec2 ? sec2.text.split('\n').map(formatSmapsLine).join('\n') : '未找到对应 smaps 段落'}</pre>
        </article>
        <article class="compare-col">
          <div class="compare-col-head"><span class="step-badge">第 4 步 · 申请 1 MiB 后（合并）</span><strong>虚拟 ${kib(r3?.size_kib)} · 已驻留物理内存 ${kib(r3?.rss_kib)}</strong></div>
          <p class="detail-copy">系统调用（L${esc(mmap3?.line)}）：<code>mmap(..., ${esc(mmap3?.bytes)}, ...) = 0x${esc(mmap3?.startHex)}</code>，区间终点 <code>0x${esc(mmap3?.endHex)}</code>。</p>
          <pre class="raw-pre raw-code-smaps">${sec3 ? sec3.text.split('\n').map(formatSmapsLine).join('\n') : '未找到对应 smaps 段落'}</pre>
        </article>
      </div>`;
    dialog(`${caseId} · 第 3→4 步合并前后原件对比`, html);
  } catch (e) {
    if (request === evidenceRequest) error(e.message);
  }
}

async function raw(caseId, kind, opts = {}) {
  const request = ++evidenceRequest;
  const kindNames = {
    syscalls: '系统调用原文 (strace)', smaps: '原始内存映射 (smaps)', pagemap: '页表项采样 (pagemap)', jsonl: '采样事件 (JSONL)', kernel: '内核状态记录', stderr: '程序错误输出',
    file: 'file 文件类型信息', file_stderr: 'file 错误输出', ldd: 'ldd 动态库依赖', ldd_stderr: 'ldd 错误输出', readelf: 'readelf 装载段信息', readelf_stderr: 'readelf 错误输出'
  };
  try {
    const sourceKind = kind === 'pagemap' ? 'jsonl' : kind;
    const res = await fetch(url('/api/evidence', { id: state.id, case: caseId, kind: sourceKind }));
    const text = await res.text();
    if (request !== evidenceRequest) return;
    if (!res.ok) throw new Error(text);
    const body = text.trim() ? formatHighlightedRaw(text, kind, opts) : '<p class="detail-copy">该命令标准错误输出为空（0 字节，未报错）。</p>';
    dialog(`${caseId} · ${kindNames[kind] || kind}`, body);
    setTimeout(() => {
      const target = $('#raw-focus');
      if (target) target.scrollIntoView({ block: 'center' });
    }, 30);
  } catch (e) {
    if (request === evidenceRequest) error(e.message);
  }
}

// 仅记录本浏览器会话主动触发或正在后台执行的任务编号，避免遗留历史任务横幅干扰回放阅读
let activeJobId = null, handledJobId = null;

async function runLessonTrial(button) {
  if (!canCollect(state.config)) return;
  const lesson = button.dataset.lessonRun;
  const trial = {from: state.id, index: state.selected, phase: state.phase, tab: state.tab, lesson, environment: state.report.environment,
    reading: state.report.data_origin === 'real_execution' && state.report.integrity?.status === 'verified'
      && state.report.status === 'completed' ? button.dataset.reading : '', message: '正在运行…'};
  if (lesson === 'stack') trial.limit = viewCases(state.report.cases, 'group3', c => c.suite)[state.selected].parameters.limit_kib;
  let mode = lesson, pattern = 'sparse';
  if (lesson === 'thp') {
    const [kind, access] = $('#thp-recipe').value.split('-');
    pattern = access;
    const parent = state.report.data_origin === 'real_execution' && state.report.integrity.status === 'verified';
    mode = kind === 'process' ? (parent ? 'policy-recheck' : 'policy') : (parent ? 'recheck' : 'lesson-thp');
  }
  const fraction = $('#trial-fraction');
  state.lessonTrial = trial;
  button.disabled = true;
  button.closest('.lesson-practice').querySelector('[role=status]').textContent = trial.message;
  try {
    state.config = await api('/api/config');
    state.job = await api('/api/run', {method: 'POST', headers: {'Content-Type':'application/json','X-VMObserve-Token':state.config.token},
      body: JSON.stringify({mode, id: trial.from, pattern, cow_fraction: fraction?.value || '1/4', mib: Number(fraction?.dataset.mib || 16)})});
    activeJobId = trial.jobId = state.job.id;
    jobUI();
  } catch (e) {
    trial.message = e.message;
    if (state.report && state.id === trial.from && state.tab === trial.tab) render();
  }
}

async function finishLessonTrial(trial, job) {
  const id = job.new_run_ids?.[0];
  await refresh();
  const onSource = () => state.id === trial.from && state.tab === trial.tab && state.selected === trial.index && state.phase === trial.phase && !document.body.classList.contains('course-reading');
  if (!id || !['completed','completed_with_deviations'].includes(job.status)) {
    trial.message = ['cancelled', 'interrupted'].includes(job.status) ? '采集已中断，已保留日志和取回的记录，可重新采集。'
      : id ? '这次实验没有完成，原因见原始证据。' : '没有取回新记录。请确认实验环境已启动后再试。';
    trial.failedRun = id;
    if (onSource()) render();
    return;
  }
  trial.to = id;
  trial.toIndex = 0;
  if (trial.lesson === 'stack') {
    const report = await api(url('/api/report', {id}));
    trial.toIndex = Math.max(0, report.cases.findIndex(c => c.parameters.limit_kib === trial.limit));
  }
  trial.message = '';
  if (onSource()) await select(id, false, {tab: trial.tab, selected: trial.toIndex, phase: trial.phase});
}

async function finishAddressTrial(trial, job) {
  try {
    await refresh();
    const newId = job.new_run_ids?.[0];
    if (!newId) throw new Error('没有取回新记录。请确认实验环境已启动，再试一次。');
    trial.newId = newId;
    const report = await api(url('/api/report', { id: newId }));
    const sample = report.cases.find(c => c.suite === 'sequence');
    if (sample?.error?.code === 'trace_tool_unavailable')
      throw new Error('当前环境的 strace 无法使用，未取得系统调用记录。可改用下方的历史实测对比。');
    if (job.status !== 'completed' || sample?.validation?.status !== 'passed' || report.integrity?.status !== 'verified')
      throw new Error('本次记录未通过完整核验，不用于地址比较。');
    if (report.data_origin !== 'real_execution' || sample?.integrity !== 'verified' || !sample.data?.allocations?.length)
      throw new Error('这次采集缺少可核对的指针地址。');
    trial.addresses = sample.data.allocations;
  } catch (e) {
    trial.error = e.message;
  }
  trial.running = false;
  if (state.tab === 'sequence' && state.id === trial.run && state.phase === 5 && state.report) render();
}

async function run(mode) {
  if (!canCollect(state.config)) return;
  error('');
  const trial = mode === 'sequence' && $('#run-sequence')
    ? { run: state.id, caseId: state.report.cases.filter(c => c.suite === 'sequence')[state.selected]?.id, running: true } : null;
  if (trial) {
    state.sequenceTrial = trial;
    $('#run-sequence').disabled = true;
  }
  try {
    state.config = await api('/api/config');
    state.job = await api('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-VMObserve-Token': state.config.token },
      body: JSON.stringify({ mode, id: state.id, group4_task: state.group4Task })
    });
    activeJobId = state.job?.id || null;
    if (trial) trial.jobId = activeJobId;
    jobUI();
  } catch (e) {
    if (trial) {
      trial.running = false;
      trial.error = e.message;
      if (state.id === trial.run && state.tab === 'sequence' && state.report) render();
    } else error(e.message);
  }
}

function jobUI() {
  const job = state.job;
  const available = canCollect(state.config);
  const running = busyJob(job) || serviceDisconnected;
  if ($('[data-lesson-run]')) $('[data-lesson-run]').disabled = !available || running;
  $('#run').hidden = !available;
  const blocked = $('#run').dataset.mode === 'sequence' && sequenceBlocker(state.config);
  $('#run').disabled = !available || running || Boolean(blocked);
  $('#run').title = blocked || '';
  if ($('#collection-mode')) $('#collection-mode').hidden = available;
  for (const id of Object.keys(runModes)) {
    const button = $('#' + id);
    if (button) {
      button.hidden = !available;
      button.disabled = !available || running;
    }
  }
  for (const id of ['cow-fraction', 'group4-task']) {
    const filter = $('#' + id);
    if (filter) filter.disabled = running;
  }
  const button = $('#run-sequence');
  if (button && state.sequenceTrial?.running) {
    button.disabled = true;
    button.textContent = '正在运行…';
  }
  const isLegacyDone = ['completed', 'completed_with_deviations'].includes(job?.status) && job.id !== activeJobId;
  const showBanner = Boolean(job) && !isLegacyDone;
  $('#job').hidden = !showBanner;
  if (!showBanner) return;
  $('#job').innerHTML = `<span>采集任务 ${esc(job.id)} · ${esc(labels[job.status] || job.status)}</span>
    ${job.status === 'running' ? `<button id="cancel-job" ${serviceDisconnected ? 'disabled' : ''}>取消采集</button>` : ''}
    ${job.status === 'cleanup_pending' ? `<p>尚未确认进程清理。恢复实验环境的 SSH 连接后，重试恢复；确认前暂停新采集。</p><button id="recover-job">重试恢复</button>` : ''}
    ${['cancelling', 'recovering'].includes(job.status) ? '<p>正在等待进程结束并保存原始记录，请稍候。</p>' : ''}
    ${job.error?.message ? `<p>${esc(job.error.message)}</p>` : ''}
    <details><summary>展开采集输出日志</summary><pre>${esc(job.log || '')}</pre></details>`;
}

$('#job').addEventListener('click', async event => {
  const action = event.target.closest('#cancel-job, #recover-job');
  if (!action || !state.job) return;
  action.disabled = true;
  const id = state.job.id;
  try {
    state.config = await api('/api/config');
    state.job = await api(action.id === 'cancel-job' ? '/api/job/cancel' : '/api/job/recover', {
      method: 'POST', headers: {'Content-Type':'application/json', 'X-VMObserve-Token':state.config.token}, body: JSON.stringify({id})});
    jobUI();
  } catch (e) { error(e.message); action.disabled = false; }
});

$('#runs').addEventListener('click', e => {
  const button = e.target.closest('[data-run]');
  if (button) select(button.dataset.run, true);
});
$('#environment').addEventListener('change', history);
$('#run').addEventListener('click', e => run(e.currentTarget.dataset.mode || 'complete'));
$('#close-dialog').addEventListener('click', () => $('#raw-dialog').close());
$('#export').addEventListener('click', () => {
  if (!state.report) return;
  const formats = [['html', '阅读本轮报告（HTML）'], ['csv', '用表格比较读数（CSV）'], ['json', '保留结构化记录（JSON）']];
  dialog('下载本轮实验结果', `<p class="detail-copy">这里导出本轮实验的采样与校验结果。想把自己的预测和解释一起写进报告，请使用 3.2 或 3.3 页底笔记区的「导出实验报告 HTML」。</p><div class="export-links">${formats.map(([format, label]) => `<a download href="${url('/api/export', { id: state.id, format })}">${label}</a>`).join('')}</div>`);
});

async function startReplay() {
  ensureReplayChrome();
  await refresh();
}

try {
  const lab = location.pathname.startsWith('/labs/') ? location.pathname.slice(6) : null;
  directory(lab);
  if ((lab === null && !location.hash) || lab === 'focus' || lab === 'extensions') {
    if (lab) renderTaskDirectory(lab);
    else renderHome();
    state.config = await api('/api/config');
    const note = $('#home-execution');
    if (note) {
      const reason = sequenceBlocker(state.config);
      note.textContent = '四站默认回放已有实测。' + (reason
        ? reason + '在 3.2 最后一步也能用两次历史记录比较地址。'
        : '在 3.2 最后一步可请求' + (state.config.executor === 'openeuler-vm' ? ' openEuler 虚拟机' : ' Linux 服务') + '重新采集，比较两次地址。');
    }
    jobUI();
    if (lab === null && location.hash && !state.id) await startReplay();
  } else if (lab === null) {
    state.config = await api('/api/config');
    await startReplay();
  } else {
    document.body.classList.add('course-reading');
    $('#content').textContent = '正在读取实验记录…';
    [state.config, state.runs] = await Promise.all([api('/api/config'), api('/api/runs')]);
    const originalPs = lab === '3.3' && location.hash === '#original-demand';
    const suite = new URLSearchParams(location.search).get('replay') ?? (lab === '3.2' ? 'sequence' : lab === '3.3' ? (location.hash === '#stack' ? 'stack' : 'demand512') : null);
    const topic = ({
      sequence: 'sequence', demand512: 'group3', 'demand512-thp': 'group3',
      'demand512-thp-allow': 'group3', 'demand512-thp-disable': 'group3', stack: 'group3'
    })[suite];
    const entry = topic && newestReplay(lab, topic, suite);
    if (entry) {
      const replayURL = new URL(entry.href, location.href);
      if (new URLSearchParams(location.search).get('verification') === '1') {
        replayURL.searchParams.set('verification', '1');
      }
      window.history.replaceState(null, '', replayURL);
      ensureReplayChrome();
      await select(entry.run.id, true, {...linkedPosition(), ...(originalPs ? {phase: 5} : {})});
      if (originalPs && $('#original-demand')) {
        $('#original-demand').closest('.original-brief-fold').open = true;
        $('#original-demand').open = true;
        $('#original-demand').scrollIntoView({block: 'center'});
      }
    } else await showLab(lab);
  }
} catch (e) {
  error(e.message);
}
