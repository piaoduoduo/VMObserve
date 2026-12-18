import { mountDesign, runStudentCode, watchStudentRun } from './student-design.js';
import { directory, viewCases } from './curriculum.js';
import { labels, loadOriginalPs, kib, table } from './ui.js';
import { worksheetPage, worksheetPageIndex, indexWorksheetDrafts, mergeWorksheetArchive, matchWorksheetEvidence, worksheetBackupDrafts, worksheetBackupSchema, worksheetDraftId, worksheetHasDraft, worksheetHasText } from './worksheet-archive.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
directory('lesson');
const verification = new URLSearchParams(location.search).get('verification') === '1';
const key = 'vmobserve-demand-worksheet-v1' + (verification ? '-ui-test' : '');
const answerOrigin = verification ? 'ui_verification' : 'learner_notes';
const replayRoot = verification ? '/?verification=1' : '/';
if (verification) document.querySelector('h1').textContent += '（界面检查模式）';

const fields = {prediction: '#prediction', explanation: '#explanation', result_notes: '#result-notes',
  own_trial: '#own-trial', extension: '#extension'};
const notes = {records: [], drafts: {}};
let report, identifier, selectedCase;
let draftId = 'unbound';
let trackedIndex = null;
let syncObservation = () => {};
let importedEvidence = null, restoreBackup = null;

async function api(path, options) {
  const r = await fetch(path, options);
  const data = await r.json();
  if (!r.ok) throw Error(data.error || r.statusText);
  return data;
}

function formValues() {
  return Object.fromEntries(Object.entries(fields).map(([name, selector]) => [name, $(selector).value]));
}

function updateRecovery() {
  $('#restore-unbound').hidden = draftId === 'unbound' || !worksheetHasText(notes.drafts.unbound) || worksheetHasText(formValues());
}

function showDraft(draft) {
  for (const [name, selector] of Object.entries(fields)) {
    $(selector).value = typeof draft?.[name] === 'string' ? draft[name] : '';
  }
  updateRecovery();
}

function persist(record) {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.drafts) notes.drafts = {...notes.drafts, ...indexWorksheetDrafts(saved.drafts)};
    if (Array.isArray(saved?.records) && saved.records.length >= notes.records.length) notes.records = saved.records;
  } catch {
    // The current form and the in-memory drafts remain available for export.
  }
  notes.drafts[draftId] = {...formValues(), phase: $('#lesson-phase')?.value || '', evidence: binding(), updated_at: new Date().toISOString()};
  if (record) notes.records.push(record);
  updateRecovery();
  try {
    localStorage.setItem(key, JSON.stringify(notes));
    $('#save-status').textContent = '草稿已自动保存在本机浏览器里。';
  } catch (e) {
    $('#save-status').textContent = '当前浏览器限制本地保存，写完记得点下方“导出笔记”。';
  }
}

function studentEvidenceAvailable(report, c) {
  return report.student_contract?.status === 'passed' && report.integrity?.status === 'verified'
    && c.integrity === 'verified' && c.validation?.status === 'passed' && c.data?.samples?.length > 0;
}

function binding() {
  const c = selectedCase;
  if (!c) return null;
  const tracked = worksheetPage(c, $('#lesson-phase')?.value, trackedIndex);
  return {
    ...(tracked ? {tracked_page: tracked} : trackedIndex !== null ? {selected_page_index: trackedIndex} : {}),
    selected_record: identifier,
    run_id: report.run_id,
    case_id: c.id,
    requested_kib: c.parameters.requested_kib ?? c.data.condition.bytes / 1024,
    repeat: c.parameters.repeat,
    course_code: c.parameters.course_code ?? c.data?.condition?.course_code ?? null,
    phase: $('#lesson-phase')?.value || null,
    report_sha256: report.original_report_sha256,
    source_sha256: report.sources,
    integrity: report.integrity.status,
    data_origin: report.data_origin,
    view_mode: report.view_mode
  };
}

async function loadObservation() {
  const query = new URLSearchParams(location.search);
  identifier = query.get('run');
  if (!identifier) {
    const runs = await api('/api/runs');
    identifier = runs.find(r => r.data_origin === 'real_execution' && !r.environment_issue && r.status === 'completed' && r.suites?.includes('demand512'))?.id;
  }
  if (!identifier) { $('#error').textContent = '还没有这项实测，先到 3.3 完成一次分批写入。'; return; }
  report = await api('/api/report?id=' + encodeURIComponent(identifier));
  $('#worksheet-evidence').href = replayRoot + '#' + new URLSearchParams({run: identifier, topic:'evidence'});
  const c = query.has('case') ? report.cases.find(item => item.id === query.get('case')) : report.cases.find(item => item.suite === 'demand512');
  if ((c?.parameters?.course_code === 'student' || c?.data?.condition?.course_code === 'student')
    && !studentEvidenceAvailable(report, c)) {
    $('#error').textContent = '这份学生记录尚未通过判题、阶段数据或原文核验。请到原始证据查看原因。';
    return;
  }
  if (!c?.data?.samples?.length || !['demand512','course'].includes(c.suite)
    || c.validation?.status === 'failed') {
    $('#error').textContent = '这份记录缺少可引用的按需调页数据。请到原始证据查看原因。';
    return;
  }
  const identity = {report_sha256: report.original_report_sha256, case_id: c.id};
  if (c.suite === 'demand512' && !c.parameters.thp_advice) {
    const page = query.get('page');
    if (/^\d+$/.test(page) && Number.isSafeInteger(Number(page))) {
      trackedIndex = Number(page);
    } else if (page === null && !query.has('phase') && !notes.drafts[worksheetDraftId(identity)]) {
      // Resume a page only for a bare case link with no whole-case draft.
      const latest = Object.values(notes.drafts)
        .filter(d => d.evidence?.report_sha256 === identity.report_sha256 && d.evidence.case_id === c.id)
        .sort((a,b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0];
      trackedIndex = worksheetPageIndex(latest?.evidence);
    }
  }
  const nextDraft = worksheetDraftId(identity, trackedIndex);
  if (notes.drafts[nextDraft]?.evidence) matchWorksheetEvidence(report, notes.drafts[nextDraft].evidence);
  selectedCase = c;
  draftId = nextDraft;
  showDraft(notes.drafts[draftId]);
  $('#provenance').textContent = (report.data_origin === 'real_execution' ? '实测回放' : '保存的记录') + ' · ' + (report.environment?.distribution?.PRETTY_NAME || report.environment?.system || '系统未记录');
  showCase(c);
  bindObservationEvidence(c, query.get('phase'));
  renderWorksheetLibrary();
}

for (const selector of Object.values(fields)) $(selector).addEventListener('input', () => {
  restoreBackup = null;
  $('#undo-worksheet-restore').hidden = true;
  persist();
});
$('#restore-unbound').addEventListener('click', () => {
  showDraft(notes.drafts.unbound);
  persist();
});

$('#save-record').addEventListener('click', () => {
  const evidence = binding();
  if (!evidence) {
    persist();
    $('#record-status').textContent = '这页还没有可引用的实测。草稿已保留，可以先导出笔记。';
    return;
  }
  persist({
    saved_at: new Date().toISOString(),
    ...formValues(),
    evidence,
    assessment: 'not_graded',
    answer_origin: answerOrigin
  });
  $('#record-status').textContent = `已保存第 ${notes.records.length} 条学习记录，并绑定了当前选中的实验证据。`;
  renderWorksheetLibrary();
});

async function resolveWorksheetEvidence(evidence) {
  const runs = await api('/api/runs');
  const candidates = runs.filter(run => run.id === evidence.selected_record || run.run_id === evidence.run_id)
    .sort((a, b) => Number(b.id === evidence.selected_record) - Number(a.id === evidence.selected_record));
  let failure;
  for (const run of candidates) {
    try {
      const original = await api('/api/report?id=' + encodeURIComponent(run.id));
      matchWorksheetEvidence(original, evidence);
      return run.id;
    } catch (error) { failure = error; }
  }
  throw failure || new Error('当前工作台没有这份完整实测。笔记已保留，可继续查看和导出。');
}

async function openWorksheet(evidence, phase = evidence.phase) {
  const id = await resolveWorksheetEvidence(evidence);
  persist();
  const query = new URLSearchParams({run: id, case: evidence.case_id});
  if (phase) query.set('phase', phase);
  const page = worksheetPageIndex(evidence);
  if (page !== null) query.set('page', page);
  if (verification) query.set('verification', '1');
  location.assign('/lesson?' + query + '#case-observation');
}

function restoreWorksheetDraft(value) {
  restoreBackup = {...formValues(), phase: $('#lesson-phase')?.value || '', trackedIndex};
  trackedIndex = worksheetPageIndex(value.evidence);
  showDraft(value);
  $('#lesson-phase').value = value.evidence?.phase || value.phase || '';
  syncObservation();
  persist();
  $('#undo-worksheet-restore').hidden = false;
}

function worksheetTextPreview(value) {
  const labels = {prediction:'预测', explanation:'解释', result_notes:'结果', own_trial:'自己的实验', extension:'拓展'};
  return `<dl>${Object.entries(labels).filter(([name]) => typeof value[name] === 'string' && value[name].trim()).map(([name, label]) =>
    `<dt>${esc(label)}</dt><dd>${esc(value[name])}</dd>`).join('')}</dl>`;
}

function renderWorksheetLibrary() {
  const drafts = Object.entries(notes.drafts).filter(([id, draft]) => id !== draftId && worksheetHasDraft(draft))
    .sort(([, a], [, b]) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  $('#worksheet-draft-entries').innerHTML = drafts.length ? `<ul>${drafts.slice(0, 100).map(([id, draft]) => {
    const evidence = draft.evidence;
    const caseName = evidence?.case_id || (id === 'unbound' ? '未引用实测的草稿' : '早期案例草稿');
    return `<li><strong>${esc(caseName)}</strong>${evidence ? ` · ${esc(evidence.run_id)}` : ''}
      ${worksheetPageIndex(evidence) !== null ? ' · #' + esc(worksheetPageIndex(evidence)) : ''}
      ${draft.phase ? ` · ${esc(draft.phase)}` : ''}
      ${evidence ? `<button type="button" data-worksheet-draft="${esc(id)}">打开草稿</button>`
        : ' · 缺少可跳转的原报告引用'}
      ${worksheetHasText(draft) ? `<details><summary>预览草稿</summary>${worksheetTextPreview(draft)}</details>` : ''}</li>`;
  }).join('')}</ul>${drafts.length > 100 ? '<p>显示最近 100 份；完整备份包含全部草稿。</p>' : ''}`
    : '<p class="detail-copy">当前没有其他草稿。</p>';
  const records = notes.records.map((record, index) => ({record, index})).reverse().slice(0, 100);
  $('#worksheet-entries').innerHTML = records.length ? records.map(({record, index}) => {
    const evidence = record.evidence;
    const same = evidence && worksheetDraftId(evidence) === draftId;
    return `<article class="note-card"><p><strong>${esc(evidence?.case_id || '旧笔记')}</strong> · ${esc(evidence?.phase || '整组六步')}${worksheetPageIndex(evidence) !== null ? ' · #' + esc(worksheetPageIndex(evidence)) : ''}</p>
      <p class="detail-copy">${esc(evidence?.run_id)} · ${esc(record.saved_at)}</p>
      ${worksheetTextPreview(record)}
      <div class="actions">${evidence ? `<button data-worksheet-open="${index}">打开对应案例</button>` : ''}
      ${same ? `<button data-worksheet-restore="${index}">复制到当前草稿</button>` : ''}</div></article>`;
  }).join('') + (notes.records.length > 100 ? '<p>显示最近 100 条；导出仍包含全部已保存回答。</p>' : '')
    : '<p class="detail-copy">还没有已保存的课程笔记。</p>';
}

$('#worksheet-draft-entries').addEventListener('click', async event => {
  const button = event.target.closest('[data-worksheet-draft]');
  const evidence = notes.drafts[button?.dataset.worksheetDraft]?.evidence;
  if (!evidence) return;
  try { await openWorksheet(evidence); }
  catch (error) { $('#import-status').textContent = error.message; }
});

$('#worksheet-entries').addEventListener('click', async event => {
  const open = event.target.closest('[data-worksheet-open]');
  const restore = event.target.closest('[data-worksheet-restore]');
  const record = notes.records[Number(open?.dataset.worksheetOpen ?? restore?.dataset.worksheetRestore)];
  if (!record) return;
  try {
    if (open) await openWorksheet(record.evidence);
    if (restore && worksheetDraftId(record.evidence) === draftId) {
      matchWorksheetEvidence(report, record.evidence);
      restoreWorksheetDraft(record);
      $('#import-status').textContent = '已复制到当前案例的草稿，可撤销这次替换；已保存回答保留。';
    }
  } catch (error) { $('#import-status').textContent = error.message; }
});

$('#undo-worksheet-restore').addEventListener('click', () => {
  if (!restoreBackup) return;
  const previous = restoreBackup;
  restoreBackup = null;
  showDraft(previous);
  trackedIndex = previous.trackedIndex;
  $('#lesson-phase').value = previous.phase;
  syncObservation();
  persist();
  $('#undo-worksheet-restore').hidden = true;
  $('#import-status').textContent = '已恢复替换前的草稿。';
});

$('#import-notes').addEventListener('click', () => $('#worksheet-file').click());
$('#worksheet-file').addEventListener('change', async event => {
  const input = event.target, file = input.files[0];
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('文件超过 20 MiB，超出课程笔记导入上限。');
    let archive;
    try { archive = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch { throw new Error('文件不是有效的 JSON，未导入任何内容。'); }
    const local = JSON.parse(localStorage.getItem(key) || JSON.stringify(notes));
    const base = {records: [...(local.records || []), ...notes.records], drafts: {...notes.drafts, ...indexWorksheetDrafts(local.drafts || {})}};
    base.drafts[draftId] = {...formValues(), phase: $('#lesson-phase')?.value || '', evidence: binding()};
    const merged = mergeWorksheetArchive(base, archive, answerOrigin);
    const activeRestored = merged.restoredDrafts.includes(draftId);
    if (selectedCase && merged.draftId === draftId) matchWorksheetEvidence(report, merged.evidence);
    if (selectedCase && activeRestored && merged.draftId !== draftId) {
      const evidence = merged.notes.drafts[draftId].evidence;
      if (evidence) matchWorksheetEvidence(report, evidence);
    }
    // One storage write: a rejected file or quota failure leaves existing notes intact.
    localStorage.setItem(key, JSON.stringify(merged.notes));
    Object.assign(notes, merged.notes);
    restoreBackup = null;
    $('#undo-worksheet-restore').hidden = true;
    if (activeRestored) {
      showDraft(notes.drafts[draftId]);
      if (selectedCase) {
        trackedIndex = worksheetPageIndex(notes.drafts[draftId].evidence);
        $('#lesson-phase').value = notes.drafts[draftId].phase;
        syncObservation();
      }
    }
    importedEvidence = merged.evidence;
    $('#open-imported').hidden = !importedEvidence;
    updateRecovery();
    $('#import-status').textContent = `导入完成：新增 ${merged.addedRecords} 条回答，跳过 ${merged.duplicates} 条重复回答；恢复 ${merged.restoredDrafts.length} 份草稿，保留本地 ${merged.keptDrafts} 份草稿。 返回实验时会核对原报告。`;
    renderWorksheetLibrary();
  } catch (error) {
    $('#import-status').textContent = ['QuotaExceededError', 'SecurityError'].includes(error.name)
      ? '浏览器未能保存，本次未导入。已有笔记保留，请导出当前草稿备份。' : error.message;
  } finally { input.value = ''; }
});
$('#open-imported').addEventListener('click', async () => {
  if (!importedEvidence) return;
  const phase = notes.drafts[worksheetDraftId(importedEvidence)]?.phase ?? importedEvidence.phase;
  try { await openWorksheet(importedEvidence, phase); }
  catch (error) { $('#import-status').textContent = error.message; }
});

function exportWorksheet(fullBackup = false) {
  persist();
  const blob = new Blob([JSON.stringify({
    schema_version: fullBackup ? worksheetBackupSchema : 'vmobserve.worksheet/v1',
    answer_origin: answerOrigin,
    assessment: 'not_graded',
    exported_at: new Date().toISOString(),
    ...formValues(),
    updated_at: notes.drafts[draftId].updated_at,
    records: notes.records,
    draft_selected_evidence: binding(),
    ...(fullBackup ? {other_drafts: worksheetBackupDrafts(notes.drafts, draftId)} : {})
  }, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = fullBackup ? 'vmobserve-worksheet-backup.json' : 'vmobserve-learning-notes.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

$('#export-notes').addEventListener('click', () => exportWorksheet());
$('#backup-worksheet').addEventListener('click', () => exportWorksheet(true));

try {
  const saved = localStorage.getItem(key);
  if (saved) {
    const parsed = JSON.parse(saved);
    if (Array.isArray(parsed.records)) notes.records = parsed.records;
    if (parsed.drafts && typeof parsed.drafts === 'object' && !Array.isArray(parsed.drafts)) notes.drafts = indexWorksheetDrafts(parsed.drafts);
    else if (worksheetHasText(parsed)) notes.drafts.unbound = parsed;
  }
} catch (e) {
  $('#save-status').textContent = '读取之前的草稿时遇到格式问题，未清除原有内容。';
}

showDraft(notes.drafts.unbound);
renderWorksheetLibrary();

function studentHint(row, status) {
  if (status === 'compile_failed') return '展开下方诊断，从第一条编译错误的文件名和行号开始，核对 course_touch 的参数与返回类型。';
  if (status === 'timeout') return '检查循环变量是否每次都向 limit 前进，尤其是 written 与 limit 相等时能否直接返回。';
  if (!row) return '';
  const hints = [];
  if (!row.memory_ok) {
    if (row.previous === row.limit && Number.isInteger(row.limit)) hints.push('本阶段没有新增位置，所有字节都应保持原样。');
    else if (row.offset === -1) hints.push('首个不符字节在块首之前，检查首次访问的下标。');
    else if (row.expected_byte === 54) hints.push('检查循环起点，已经写过的前缀需要保留。');
    else if (row.expected_byte === 7) hints.push('检查是否漏写了新位置，目标字节值应为 7。');
    else hints.push('检查循环上界和步长，只能修改本阶段新增位置的首字节。');
    if (Number.isSafeInteger(row.stride) && row.stride > 0 && Number.isSafeInteger(row.offset) && row.offset >= 0) {
      const index = Math.floor(row.offset / row.stride), rest = row.offset % row.stride;
      hints.push(`本次 page_bytes 为 ${row.stride}，偏移 ${row.offset} = ${index} × ${row.stride} + ${rest}。` +
        (rest ? '这个偏移不在步长边界上，检查是否写死了步长。' : '对照 written 和 limit 检查这个位置。'));
    }
  }
  if (row.returned !== row.limit) hints.push(`返回值应为累计位置数 ${row.limit}，实际返回 ${row.returned}。检查是否只计算了新增量。`);
  return hints.join('');
}

function studentResult(report, identifier) {
  const grade = report.student_contract;
  if (!grade || report.integrity?.status !== 'verified') return '<p>判题证据不完整，无法核对。</p>';
  const checks = {empty_stage: '空阶段不写入', first_position: '首次写入', extend_prefix: '保留已写前缀',
    different_stride: '适配不同步长'};
  const headers = ['检查', '结果', '返回值 / 目标', '写入检查'];
  const firstFailure = grade.checks.find(row => row.status === 'failed');
  const hint = studentHint(firstFailure, grade.status);
  const mismatchNote = row => {
    if (row.actual_byte === 165 && row.expected_byte === 7) {
      return '。这里还保留着判题缓冲区的初始值（165 / 0xA5），该位置的最终值与要求的 7 不符。';
    }
    if (row.expected_byte === 54) {
      return '。54（0x36）是判题器为前阶段已写前缀留下的保护标记，说明循环重写了已有前缀（应从 written 开始，不要从 0 开始）。';
    }
    if (row.expected_byte === 165 && row.actual_byte !== 165) {
      return '。165（0xA5）是未写入区域的保护填充值，请核对写入范围、步长和循环上界。';
    }
    return '';
  };
  const rows = grade.checks.map(row => [
    checks[row.check] || row.check, row.status === 'passed' ? '通过' : '未通过', `${row.returned} / ${row.limit}`,
    row.memory_ok ? '通过' : `相对块首偏移 ${row.offset}，读到 ${row.actual_byte}，应为 ${row.expected_byte}${mismatchNote(row)}`
  ]);
  const cases = report.cases.filter(item => item.suite === 'course')
    .sort((a,b) => b.parameters.requested_kib - a.parameters.requested_kib || a.parameters.repeat - b.parameters.repeat);
  const status = {passed:'通过', compile_failed:'编译失败', failed:'未通过', timeout:'超时', cancelled:'已取消', unverified:'证据未通过核验'};
  const validation = {passed: '通过', failed: '未通过', deviation: '有偏差', insufficient_evidence: '证据不足'};
  const measurements = grade.status === 'passed' && cases.length ? `<div class="table-wrap"><table>
    <thead><tr>${['申请量', '轮次', '阶段校验', '写完 RSS', '写完当步次缺页', '作答'].map(label => `<th scope="col">${esc(label)}</th>`).join('')}</tr></thead>
    <tbody>${cases.map(item => {
      const final = item.data?.samples?.find(sample => sample.phase === 'write_all');
      const verdict = item.status === 'completed' ? validation[item.validation?.status] : labels[item.status];
      const size = kib(item.parameters.requested_kib);
      const repeat = item.parameters.repeat;
      const cells = [size, repeat, verdict ?? '待核对', final?.mapping_present ? kib(final.rss_kib) : '—', final?.action_minor ?? '—'];
      const query = new URLSearchParams({run: identifier, case: item.id});
      if (verification) query.set('verification', '1');
      const link = studentEvidenceAvailable(report, item)
        ? `<a href="/lesson?${esc(query)}#case-observation" aria-label="引用 ${esc(size)} 第 ${esc(repeat)} 轮">引用该组</a>`
        : '—';
      return `<tr>${cells.map(value => `<td>${esc(value)}</td>`).join('')}<td>${link}</td></tr>`;
    }).join('')}</tbody></table></div>` : '';
  return `<p><strong>写入契约 · ${status[grade.status] || '待核对'}</strong> · ${esc(report.run_id)}</p>
    ${firstFailure ? `<p>先核对未通过的第一项：${esc(checks[firstFailure.check] || firstFailure.check)}。修改 <code>student.c</code> 后重新判题。</p>` : ''}
    ${hint ? `<p class="tracker-feedback">${esc(hint)}</p>` : ''}
    ${rows.length ? table(headers, rows) : ''}
    ${grade.diagnostics ? `<details><summary>查看编译或执行诊断</summary><pre>${esc(grade.diagnostics)}</pre></details>` : ''}
    ${measurements}`;
}

async function loadStudentLab() {
  const picker = $('#student-run');
  const status = $('#student-status');
  const result = $('#student-result');
  const refresh = $('#student-refresh');
  const notify = text => { status.textContent = text; };
  const list = async () => (await api('/api/runs')).sort((a,b) => b.run_id.localeCompare(a.run_id));
  const read = id => api('/api/report?id=' + encodeURIComponent(id));
  let revision = 0;
  function populate(records, id) {
    picker.innerHTML = records.length ? records.map(run =>
      `<option value="${esc(run.id)}">${esc(run.run_id)} · ${esc(run.distribution)} · ${esc(labels[run.status] || '待核对')}</option>`).join('')
      : '<option>暂无判题记录</option>';
    picker.disabled = !records.length;
    if (records.length) picker.value = records.some(run => run.id === id) ? id : records[0].id;
  }
  function receive(records, item, report, submitted = false) {
    revision++;
    populate(records.filter(run => run.student_contract), item.id);
    result.innerHTML = studentResult(report, item.id);
    const passed = report.student_contract.status === 'passed' && report.status === 'completed';
    setDesignReport(report, passed, submitted);
    const text = passed ? '判题通过，已核对源码。保存过预测方案时会自动对比。'
      : report.student_contract.status === 'compile_failed' ? '编译失败，请展开下方编译诊断，修改后再运行。'
      : report.student_contract.status === 'passed' ? '判题通过，但采集未全部通过，请查看下方记录。'
      : '本次未通过，请根据下方第一项失败提示修改代码。';
    notify(text);
    return text;
  }
  const watcher = watchStudentRun({list, read, notify, receive});
  const setDesignReport = mountDesign($('#student-design'), verification, {
    async run(code, rounds, onStart) {
      watcher.stop();
      revision++;
      const disabled = picker.disabled;
      picker.disabled = refresh.disabled = true;
      if (!disabled) picker.selectedIndex = -1;
      result.replaceChildren();
      setDesignReport(null);
      notify('');
      try {
        const {id, report} = await runStudentCode(code, rounds, onStart);
        const records = await list();
        return receive(records, {id}, report, true);
      } catch (err) {
        picker.disabled = disabled;
        notify(disabled ? '暂无判题记录。' : '本次未载入结果。可从上方选择以前的判题记录。');
        throw err;
      } finally { refresh.disabled = false; }
    },
    download(text, rounds) {
      revision++;
      result.replaceChildren();
      picker.selectedIndex = -1;
      if (globalThis.crypto?.subtle) watcher.start(text, rounds);
      else notify('当前环境无法核对源码哈希，请手动刷新判题记录。');
    },
    cancel() { watcher.stop(); notify('自动查找已停止，需要时可刷新判题记录。'); }
  });
  async function show(reload, preferred) {
    watcher.stop();
    const request = ++revision;
    notify('正在核对判题记录…');
    result.replaceChildren();
    setDesignReport(null);
    try {
      if (reload) {
        const records = (await list()).filter(run => run.student_contract);
        if (request !== revision) return;
        populate(records, preferred);
        if (!records.length) {
          notify('还没有判题记录。完成运行后点“刷新判题记录”，无需重新加载页面。');
          return;
        }
      }
      const report = await read(picker.value);
      if (request !== revision) return;
      result.innerHTML = studentResult(report, picker.value);
      setDesignReport(report);
      notify('');
    } catch (error) {
      if (request === revision) notify(error.message);
    }
  }
  picker.addEventListener('change', () => show(false));
  refresh.addEventListener('click', () => show(true));
  await show(true, new URLSearchParams(location.search).get('run'));
}

try {
  if (location.hash === '#original-demand') $('#original-demand').open = true;
  await Promise.all([loadOriginalPs($('#original-ps')), loadObservation(), loadStudentLab()]);
} catch (e) {
  if ($('#error')) $('#error').textContent = e.message;
}

function bindObservationEvidence(c, requestedPhase) {
  const phases = c.data.samples.map(sample => sample.phase);
  const picker = $('#lesson-phase');
  const link = $('#worksheet-evidence');
  const details = $('#worksheet-jsonl');
  const raw = $('#worksheet-jsonl-lines');
  const topic = c.suite === 'course' ? 'course' : 'group3';
  const cases = viewCases(report.cases, topic, item => item.suite);
  if (topic === 'course') {
    cases.sort((a,b) => b.parameters.requested_kib - a.parameters.requested_kib || a.parameters.repeat - b.parameters.repeat);
  }
  const caseIndex = cases.indexOf(c);
  const restoredPhase = requestedPhase ?? notes.drafts[draftId]?.phase;
  if (phases.includes(restoredPhase)) picker.value = restoredPhase;
  details.hidden = !c.artifacts?.jsonl;
  const query = new URLSearchParams({id: identifier, case: c.id, kind: 'jsonl'});
  let samples;
  let request;

  async function readSamples() {
    const response = await fetch('/api/evidence?' + query);
    if (!response.ok) throw Error('采样原文暂时无法核对。');
    return (await response.text()).split(/\r?\n/).flatMap((text, index) => {
      if (!text.trim()) return [];
      try {
        const row = JSON.parse(text);
        return (row?.kind === 'sample' || (c.suite === 'course' && row?.kind === 'pagemap')) ? [{text, phase: row.phase, line: index + 1}] : [];
      } catch {
        return [];
      }
    });
  }

  async function sync() {
    const position = new URLSearchParams({run: identifier, topic, case: caseIndex});
    const selected = phases.indexOf(picker.value);
    position.set('step', Math.max(0, selected));
    const citation = $('#worksheet-page');
    const tracked = worksheetPage(c, picker.value, trackedIndex);
    citation.hidden = trackedIndex === null;
    if (tracked) {
      position.set('page', tracked.page_index);
      const state = tracked.present ? '已驻留' : tracked.swapped ? '已换出' : '未驻留';
      const written = tracked.expected_written === null ? '写入范围未记录'
        : tracked.expected_written ? '实验循环已写到' : '实验循环尚未写到';
      citation.textContent = `本步引用 #${tracked.page_index}（0x${tracked.vaddr}）。Present = ${Number(tracked.present)}，${state}。过程记录显示${written}。`;
    } else if (trackedIndex !== null) {
      citation.textContent = selected < 0 ? '对照整组六步时不引用单页。选一个采样阶段可核对 #' + trackedIndex + '。'
        : '本步未采到 #' + trackedIndex + ' 的同地址页表项，回答只引用阶段数据。';
    }
    link.href = replayRoot + '#' + position;
    link.textContent = selected >= 0 ? '打开这一步的回放与 smaps' : '打开本组回放与 smaps';
    $('#worksheet-back').href = link.href;
    $('#worksheet-back').textContent = selected >= 0 ? '← 返回引用的实验步骤' : '← 返回引用的实验';
    document.querySelectorAll('#case-observation tbody tr').forEach((row, index) => {
      row.classList.toggle('row-active', index === selected);
    });
    if (details.hidden || !details.open) return;
    if (!samples) {
      raw.textContent = '正在读取采样原文…';
      try {
        request ??= readSamples();
        samples = await request;
      } catch (error) {
        request = null;
        raw.textContent = error.message;
        return;
      }
    }
    const phase = picker.value;
    const rows = samples.filter(row => !phase || row.phase === phase);
    raw.textContent = rows.length ? rows.map(row => `L${row.line}  ${row.text}`).join('\n') : '该阶段缺少采样原文。';
  }

  syncObservation = () => {
    const page = new URL(location.href);
    page.searchParams.set('run', identifier);
    page.searchParams.set('case', c.id);
    if (picker.value) page.searchParams.set('phase', picker.value);
    else page.searchParams.delete('phase');
    if (trackedIndex !== null) page.searchParams.set('page', trackedIndex);
    else page.searchParams.delete('page');
    window.history.replaceState(null, '', page);
    return sync();
  };
  picker.addEventListener('change', () => { syncObservation(); persist(); });
  details.addEventListener('toggle', sync);
  sync();
}

function showCase(c) {
  const size = c.parameters.requested_kib ?? c.data.condition.bytes / 1024;
  const names = ['申请前', '申请后', '写到 ¼', '写到 ½', '写完', '释放后'];
  const step = c.data.condition?.step_pages;
  $('#case-observation').innerHTML = `<h3>${kib(size)} 分批写入</h3>
    ${step ? '<p>每 ' + esc(step) + ' 页写一次，进度按目标写入位置数计算。</p>' : ''}
    <p id="worksheet-page" class="detail-copy" aria-live="polite" hidden></p>
    <label>回答引用哪一步 <select id="lesson-phase"><option value="">对照整组六步</option>${c.data.samples.map((s,i) => `<option value="${esc(s.phase)}">${names[i]}</option>`).join('')}</select></label>
    <div class="table-wrap"><table><thead><tr><th>阶段</th><th>累计写入位置</th><th>目标映射 RSS</th><th>本步次缺页</th></tr></thead>
    <tbody>${c.data.samples.map((s,i) => `<tr><td>${names[i]}</td><td>${s.phase === 'freed' ? '—' : esc(s.written_positions ?? s.count)}</td><td>${s.mapping_present ? kib(s.rss_kib) : '无目标映射'}</td><td>${s.action_minor}</td></tr>`).join('')}</tbody></table></div>`;
}
