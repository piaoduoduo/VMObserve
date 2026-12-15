import {codeStep, stripStep, withStep, mountTrace, verifiedSeries} from './student-trace.js';
import {api, download, esc, kib, table} from './ui.js';

const sizes = [1, 256, 1024, 16384];
const phases = {allocated: '申请后', write_quarter: '写到 ¼', write_half: '写到 ½', write_all: '写完'};
const metrics = {rss_kib: '目标映射 RSS（KiB）', action_minor: '本步进程次缺页（次）'};
const directions = {less: '更小', same: '相同', more: '更大'};
const source = 'lessons/demand/student.h';
const positive = v => Number.isSafeInteger(v) && v > 0;
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

export function validatePlan(plan) {
  if (!sizes.includes(plan?.a) || !sizes.includes(plan.b) || plan.a === plan.b)
    throw Error('请为 A、B 选择不同的申请尺寸。');
  if (!Object.hasOwn(phases, plan.phase) || !Object.hasOwn(metrics, plan.metric)
      || !positive(plan.rounds) || plan.rounds > 5) throw Error('请核对阶段、指标和轮数。');
  if (!Object.hasOwn(directions, plan.guess)) throw Error('先预测 B 相对 A 的变化方向。');
  if (typeof plan.reason !== 'string' || !plan.reason.trim() || plan.reason.length > 500)
    throw Error('用一句话写下预测理由，再保存方案。');
  return plan;
}

export function compareDesign(plan, report) {
  validatePlan(plan);
  if (report?.data_origin !== 'real_execution' || report.integrity?.status !== 'verified'
      || report.status !== 'completed' || report.student_contract?.status !== 'passed'
      || !hash(report.original_report_sha256) || !hash(report.sources?.[source]))
    throw Error('请选择通过 C 判题、采集和原件核验的学生记录。');
  const cases = report.cases.filter(c => c.suite === 'course' && c.parameters?.course_code === 'student');
  if (cases.some(c => !positive(c.parameters.repeat) || c.parameters.repeat > plan.rounds))
    throw Error('实测轮数与方案不一致，请核对运行命令或选择匹配记录。');
  function read(size, repeat) {
    const found = cases.filter(c => c.parameters.requested_kib === size && c.parameters.repeat === repeat);
    const label = '第 ' + repeat + ' 轮 ' + kib(size);
    if (found.length !== 1) throw Error(label + ' 缺失或重复，不能配对。');
    const [c] = found;
    if (c.integrity !== 'verified' || c.status !== 'completed' || c.validation?.status !== 'passed')
      throw Error(label + ' 未通过案例核验。');
    const cond = c.data?.condition;
    if (!positive(cond?.page_bytes) || cond.page_bytes !== report.environment?.page_bytes
        || cond.requested_kib !== size || cond.course_code !== 'student')
      throw Error(label + ' 的采集条件与报告不符。');
    const samples = (c.data.samples || []).filter(s => s.phase === plan.phase);
    const s = samples[0];
    if (samples.length !== 1 || !Number.isSafeInteger(s[plan.metric]) || s[plan.metric] < 0
        || (plan.metric === 'rss_kib' && s.mapping_present !== true))
      throw Error(label + ' 缺少唯一有效的本步读数。');
    return {id:c.id, value:s[plan.metric], written:s.written_positions};
  }
  const rows = Array.from({length:plan.rounds}, (_, i) => {
    const a = read(plan.a, i + 1), b = read(plan.b, i + 1);
    return {repeat:i + 1, a, b, delta:b.value - a.value};
  });
  const sorted = rows.map(r => r.delta).sort((a,b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const direction = n => n === 0 ? 'same' : n > 0 ? 'more' : 'less';
  return {rows, median, direction:direction(median), hits:rows.filter(r => direction(r.delta) === plan.guess).length};
}

const signed = n => (n > 0 ? '+' : '') + n;
export function designSummary(plan, report) {
  const {rows, median, direction, hits} = compareDesign(plan, report);
  const env = report.environment;
  const unit = plan.metric === 'rss_kib' ? 'KiB' : '次';
  return `<h3>${phases[plan.phase]} · ${metrics[plan.metric]}</h3>
    <p>计划每 ${esc(report.cases.find(c => c.suite === 'course')?.data?.condition?.step_pages ?? 1)} 页写一次。A 申请 ${kib(plan.a)}，B 申请 ${kib(plan.b)}。你预测 B ${directions[plan.guess]}。理由：${esc(plan.reason)}</p>
    <p><strong>B − A 差值中位数 ${signed(median)} ${unit}</strong>，${hits} / ${rows.length} 轮与预测一致。
    ${direction === plan.guess ? '中位数方向符合预测。' : '中位数方向与预测不同，请逐轮检查。'}</p>
    ${table(['轮次','A','B','B − A','累计写入位置 A / B'], rows.map(r => [
      r.repeat, r.a.value, r.b.value, signed(r.delta), (r.a.written ?? '—') + ' / ' + (r.b.written ?? '—')]))}
    <p>${plan.metric === 'rss_kib' ? 'RSS 统计整个目标映射，可能包含分配器使用的其他内存。' : '次缺页只统计当前动作期间的进程增量，不能直接当作新增物理页数。'}
    同一阶段写入的位置数可能不同。请结合步长和写入范围解释差值。</p>
    <details><summary>核对运行、案例与源码</summary>
    <p>历史实测 · ${esc(report.run_id)} · ${esc(env.kernel)} · 基础页 ${env.page_bytes} 字节</p>
    <p>报告 SHA-256 <code>${esc(report.original_report_sha256)}</code><br>学生源码 SHA-256 <code>${esc(report.sources[source])}</code></p>
    ${rows.map(r => '<p>第 ' + r.repeat + ' 轮 · ' + esc(r.a.id) + ' / ' + esc(r.b.id) + '</p>').join('')}</details>`;
}

export async function codeHash(code) {
  const bytes = new TextEncoder().encode(code);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}

// Catalog entries are only hints. Confirm the downloaded bytes and the
// requested rounds against the replayed report before switching records.
export function watchStudentRun({list, read, notify, receive, schedule = setTimeout, cancel = clearTimeout}) {
  let revision = 0, timer;
  function stop() {
    revision++;
    cancel(timer);
  }
  async function start(text, rounds) {
    stop();
    const request = revision;
    const active = () => request === revision;
    let digest;
    const seen = new Set();
    let polls = 0;
    const deadline = Date.now() + 300000;
    notify('正在登记下载前已有的记录…');
    try {
      const initial = await list();
      if (!active()) return;
      initial.forEach(run => seen.add(run.run_id));
      digest = await codeHash(text);
      if (!active()) return;
    } catch {
      if (active()) notify('无法启动自动查找。运行后可手动刷新判题记录。');
      return;
    }
    notify('正在等候新判题记录，最多 5 分钟。请在终端运行命令。');
    async function poll() {
      if (!active()) return;
      if (++polls > 60 || Date.now() > deadline) {
        notify('未找到匹配的新记录。请核对输出目录与轮数，或手动刷新判题记录。');
        return;
      }
      try {
        const records = await list();
        if (!active()) return;
        for (const item of records) {
          if (!item.student_contract || seen.has(item.run_id) || item.status === 'running') continue;
          let report;
          try { report = await read(item.id); }
          catch {
            if (!active()) return;
            notify('一份记录暂时无法打开，继续检查其他结果。');
            continue;
          }
          if (!active()) return;
          if (report.status === 'running' || report.integrity?.status !== 'verified') continue;
          if (Date.now() > deadline) break;
          seen.add(item.run_id);
          if (report.run_id !== item.run_id || report.data_origin !== 'real_execution'
              || !report.student_contract || report.sources?.[source] !== digest) {
            notify('发现其他记录，继续等候与下载代码一致的结果。');
            continue;
          }
          if (rounds && report.student_contract.status === 'passed'
              && Math.max(...report.cases.filter(c => c.suite === 'course').map(c => c.parameters.repeat)) !== rounds) {
            notify('新记录的轮数与方案不同，继续等候。');
            continue;
          }
          receive(records, item, report);
          return;
        }
      } catch {
        if (active()) notify('暂时无法读取新记录，稍后自动重试。');
      }
      if (active()) timer = schedule(poll, 5000);
    }
    timer = schedule(poll, 5000);
  }
  return {start, stop};
}

export async function runStudentCode(code, rounds, onStart, request = api,
    pause = () => new Promise(resolve => setTimeout(resolve, 1000))) {
  if (!code.trim()) throw Error('请先填写 course_touch。');
  const digest = await codeHash(code);
  const {token} = await request('/api/config');
  const post = (url, data) => request(url, {method:'POST',
    headers:{'Content-Type':'application/json','X-VMObserve-Token':token}, body:JSON.stringify(data)});
  const {id} = await post('/api/student/run', {code, rounds});
  if (!id) throw Error('未收到任务编号，请刷新判题记录。');
  onStart(() => post('/api/job/cancel', {id}));
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    await pause();
    const job = await request('/api/job');
    if (job?.id !== id) throw Error('当前任务已切换，请刷新判题记录查看之前的结果。');
    if (['running','cancelling','recovering'].includes(job.status)) continue;
    if (job.status === 'cancelled') throw Error('已停止运行，修改后可再次提交。');
    if (job.status === 'cleanup_pending') throw Error('上次任务仍需清理，请回到实验台检查任务状态。');
    if (job.new_run_ids?.length !== 1) throw Error('未生成报告，请检查课程 WSL 或 Linux 环境是否支持隔离运行，并已安装 GCC。');
    const key = job.new_run_ids[0];
    const report = await request('/api/report?id=' + encodeURIComponent(key));
    if (key !== 'local--' + report.run_id || report.data_origin !== 'real_execution'
        || report.integrity?.status !== 'verified' || !report.student_contract
        || report.sources?.[source] !== digest || report.status === 'running') {
      throw Error('无法核实这份报告与本次代码一致，已停止自动对比。');
    }
    if (report.student_contract.status === 'passed' && report.status === 'completed') {
      const actual = verifiedSeries(report);
      if (actual.length !== rounds * sizes.length || actual.some(c => c.data.condition.step_pages !== codeStep(code))
          || Array.from({length:rounds}, (_,i) => i+1).some(n => sizes.some(size =>
            actual.filter(c => c.parameters.repeat === n && c.parameters.requested_kib === size).length !== 1))) {
        throw Error('采集尺寸、轮数或步长与本次提交不一致，已暂停对比。请刷新并核对记录。');
      }
    }
    return {id:key, report};
  }
  throw Error('等候超时，请稍后刷新判题记录。');
}

function bindEditor(host, key, invalidate, onDownload) {
  const editor = host.querySelector('[data-code]');
  const message = host.querySelector('[data-code-status]');
  const save = host.querySelector('[data-download-code]');
  const details = host.querySelector('.design-editor');
  const step = host.querySelector('[data-step-pages]');
  const sync = () => { step.value = String(codeStep(editor.value)); };
  const draftKey = key + '-code';
  try {
    const saved = localStorage.getItem(draftKey);
    if (saved !== null) editor.value = saved;
  } catch { /* Storage is optional. */ }
  sync();
  step.addEventListener('change', () => {
    if (!editor.value.trim()) { sync(); message.textContent = '请先载入或填写 C 代码。'; return; }
    editor.value = withStep(editor.value, Number(step.value));
    editor.dispatchEvent(new Event('input'));
  });
  let loading = false;
  details.addEventListener('toggle', async () => {
    if (!details.open || loading || editor.value) return;
    loading = true;
    const revision = editor.value;
    try {
      const {student} = await api('/api/lesson');
      if (typeof student !== 'string') throw Error();
      if (editor.value === revision) {
        editor.value = student;
        sync();
      }
    } catch { message.textContent = '模板加载失败，可粘贴自己的 student.c。'; }
    finally { loading = false; }
  });
  editor.addEventListener('input', () => {
    sync();
    host.querySelector('[data-page-guess]').value = '';
    host.querySelector('[data-live-trace]').replaceChildren();
    invalidate();
    try {
      localStorage.setItem(draftKey, editor.value);
      message.textContent = '代码草稿保存在当前浏览器。';
    } catch { message.textContent = '本机无法保存草稿，请及时下载代码。'; }
  });
  save.addEventListener('click', () => {
    if (!editor.value.trim()) { message.textContent = '请先填写代码。'; return; }
    onDownload(editor.value);
    const file = URL.createObjectURL(new Blob([editor.value], {type:'text/plain;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = file;
    link.download = 'student.c';
    link.click();
    setTimeout(() => URL.revokeObjectURL(file), 1000);
    message.textContent = '将下载的 student.c 放到项目根目录，保留原文件备份，再运行方案命令。';
  });
  return () => editor.value;
}

export function mountDesign(host, verification, actions = {}) {
  if (!host?.querySelector) return () => {};
  const key = 'vmobserve-student-plan-v1' + (verification ? '-verification' : '');
  const options = items => Object.entries(items).map(([v,label]) => `<option value="${v}">${label}</option>`).join('');
  const sizeOptions = options(Object.fromEntries(sizes.map(n => [n,kib(n)])));
  host.innerHTML = `<summary>自主实验 · 换一个申请尺寸，读数会怎样？</summary>
    <p>先比较两种申请量，再固定尺寸改变步长。每轮实测四种尺寸，保存方案后可核对预测并导出图表。</p>
    <form>
      <div class="design-grid">
        <label>A 申请量<select name="a">${sizeOptions}</select></label>
        <label>B 申请量<select name="b">${sizeOptions}</select></label>
        <label>观察阶段<select name="phase">${options(phases)}</select></label>
        <label>比较指标<select name="metric">${options(metrics)}</select></label>
        <label>重复轮数<select name="rounds">${[1,2,3,4,5].map(n => '<option>'+n+'</option>').join('')}</select></label>
        <label>B 相对 A<select name="guess" required><option value="">请选择预测</option>${options(directions)}</select></label>
      </div>
      <label>为什么这样猜？<textarea name="reason" rows="2" maxlength="500" required placeholder="想一想，申请空间和实际写入分别会影响什么？"></textarea></label>
      <button class="primary" type="submit">保存预测方案（可选）</button>
    </form>
    <p role="status"></p>
    <details class="design-editor" open><summary>编写或粘贴自己的 student.c</summary>
      <p>保持 16 MiB 申请量，先每页写一次，再把步长改成 4 页。页号 1 没被循环选中时，还会驻留吗？</p>
      <div class="design-grid">
        <label>写入步长（同步到源码首行）<select data-step-pages><option value="1">每页</option><option value="2">每 2 页</option><option value="4">每 4 页</option><option value="8">每 8 页</option></select></label>
        <label>预测第 1 轮 16 MiB 写完时，页号 1 的 Present 位<select data-page-guess><option value="">先想一想</option><option value="0">0 · 未驻留</option><option value="1">1 · 已驻留</option></select></label>
      </div>
      <p>页号从 0 开始。函数参数 <code>page_bytes</code> 是本轮的实际写入间隔，驱动已乘过步长。改完代码再选预测。</p>
      <label>实现 course_touch，只写本阶段新增位置
        <textarea data-code rows="13" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
      </label>
      <button type="button" class="primary" data-run-code>运行并判题</button>
      <button type="button" data-stop-code hidden>停止运行</button>
      <button type="button" data-download-code>下载 student.c</button>
      <p data-code-status role="status">本机 Linux 隔离运行，Windows 使用 WSL2。每轮测四种尺寸，源码与报告保存在本机。</p>
    </details>
    <section data-live-trace aria-live="polite"></section>
    <div class="design-command" hidden>
      <details><summary>备用方式 · 下载后在 Linux 或 Windows 运行</summary><p>在项目根目录运行下方对应平台的命令。下载后本页会自动查找同一份代码的新记录。使用默认输出目录，保持本页打开；也可在下方刷新判题记录。</p>
      <pre></pre></details>
      <button type="button">对比当前判题记录</button>
    </div><div class="design-output" aria-live="polite"></div>`;
  if (globalThis.location?.hash === '#student-design') host.open = true;
  const get = s => host.querySelector(s);
  const form = get('form'), fields = form.elements, status = get('[role=status]');
  const command = get('.design-command'), output = get('.design-output');
  let plan = null, report = null, revision = 0;
  const invalidate = () => { revision++; output.replaceChildren(); };
  let waiting = false;
  function changed() {
    invalidate();
    if (waiting) actions.cancel?.();
    waiting = false;
  }
  const code = bindEditor(host, key, changed, text => {
    invalidate();
    report = null;
    waiting = true;
    actions.download?.(text, plan?.rounds);
  });
  const run = get('[data-run-code]'), stop = get('[data-stop-code]');
  const message = get('[data-code-status]');
  let cancel = null;
  stop.addEventListener('click', async () => {
    if (!cancel) return;
    const current = cancel;
    stop.disabled = true;
    message.textContent = '正在停止本次任务…';
    try { await current(); }
    catch { if (cancel === current) { stop.disabled = false; message.textContent = '停止请求失败，仍在等待判题结果。'; } }
  });
  run.addEventListener('click', async () => {
    if (run.disabled || !actions.run) return;
    changed();
    report = null;
    const controls = [run, get('[data-step-pages]'), get('[data-page-guess]'), get('[data-code]'), get('[data-download-code]'), ...form.elements, command.querySelector('button')];
    controls.forEach(c => { c.disabled = true; });
    message.textContent = '正在提交代码…';
    try {
      message.textContent = await actions.run(code(), Number(fields.namedItem('rounds').value), callback => {
        cancel = callback;
        stop.hidden = stop.disabled = false;
        message.textContent = '正在隔离环境中编译和判题，通过后自动采集，请保持页面打开。';
      });
    } catch (err) {
      message.textContent = err.message === 'An experiment is already running' ? '已有实验运行中，请等它结束后再试。' : err.message;
    } finally {
      cancel = null;
      stop.hidden = true;
      controls.forEach(c => { c.disabled = false; });
    }
  });
  const apply = value => {
    plan = validatePlan(value);
    for (const k of ['a','b','metric','phase','rounds','guess','reason']) fields.namedItem(k).value = plan[k];
    command.hidden = false;
    get('pre').textContent = '# Linux\npython3 -B work/run_all.py --suite course --course-code student --student-source ./student.c --repeats ' + plan.rounds
      + '\n\n# Windows · 已配置 openEuler\n.\\work\\vm.ps1 retest -StudentSource .\\student.c --suite course --course-code student --repeats ' + plan.rounds;
  };
  fields.namedItem('b').value = '16384';
  fields.namedItem('phase').value = 'write_all';
  try {
    const saved = localStorage.getItem(key);
    if (saved) { apply(JSON.parse(saved)); status.textContent = '已恢复上次保存的实验方案。'; host.open = true; }
  } catch { status.textContent = '无法恢复本机方案，可以重新填写。'; }
  form.addEventListener('input', () => {
    plan = null;
    command.hidden = true;
    changed();
    status.textContent = '修改后请重新保存方案。';
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const value = Object.fromEntries(new FormData(form));
    for (const k of ['a','b','rounds']) value[k] = Number(value[k]);
    changed();
    try { apply(value); } catch (err) { status.textContent = err.message; return; }
    try { localStorage.setItem(key, JSON.stringify(plan)); status.textContent = '方案已保存在本机。'; }
    catch { status.textContent = '浏览器无法保存方案，刷新前请自行记录。'; }
  });
  async function compare() {
    invalidate();
    const request = revision;
    if (!plan) return;
    if (!report) { output.textContent = '请先在下方选择已完成的判题记录。'; return; }
    try {
      const readings = designSummary(plan, report);
      const draft = code();
      const digest = draft.trim() && globalThis.crypto?.subtle ? await codeHash(draft) : null;
      if (request !== revision) return;
      const origin = !digest ? '未核对编辑器代码，以下仅为所选记录回放。'
        : digest === report.sources[source] ? '编辑器代码与这份记录的源码哈希一致。'
        : '编辑器代码与实测源码不同。以下仅为所选记录回放，请点击“运行并判题”重新采集后再核对。';
      const summary = '<p><strong>' + origin + '</strong></p>' + readings;
      const noteKey = key + '-analysis-' + JSON.stringify([
        report.original_report_sha256, plan.a, plan.b, plan.phase, plan.metric, plan.rounds, plan.guess, plan.reason
      ]);
      output.innerHTML = summary + '<label>我的解释与下一次复验' +
        '<textarea rows="3" maxlength="1500" placeholder="哪一轮与预期不同？如果换一个阶段，你会怎样验证？"></textarea></label>' +
        '<small role="status"></small><button type="button">导出实验对比 HTML</button>';
      const analysis = output.querySelector('textarea');
      const noteStatus = output.querySelector('small');
      try {
        analysis.value = localStorage.getItem(noteKey) || '';
        if (analysis.value) noteStatus.textContent = '已恢复这份记录和方案的解释。';
      } catch { noteStatus.textContent = '浏览器不允许读取草稿。'; }
      analysis.addEventListener('input', () => {
        try {
          if (analysis.value) localStorage.setItem(noteKey, analysis.value);
          else localStorage.removeItem(noteKey);
          noteStatus.textContent = analysis.value ? '本次解释已保存到当前浏览器。' : '本次解释已清空。';
        } catch { noteStatus.textContent = '无法保存解释，切换前请先导出。'; }
      });
      output.querySelector('button').addEventListener('click', () => {
        const explanation = output.querySelector('textarea').value.trim();
        const panel = get('[data-live-trace]');
        const trace = panel.querySelector('[data-trace-body]')?.innerHTML;
        const comparison = panel.querySelector('[data-prior]')?.innerHTML;
        const attachment = trace ? '<h2>所选学生程序页表实测</h2>' + trace + (comparison || '') : '';
        download('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>VMObserve 自主实验</title>' +
          '<style>body{margin:3em auto;max-width:800px;padding:1em;font:16px/1.7 system-ui;color:#142b50;overflow-wrap:anywhere}table{border-collapse:collapse;width:100%}.table-wrap{overflow:auto}.trace-bar{height:6px;background:#e5edfa}.trace-bar span{display:block;height:100%;background:#2163d8}.trace-bar.minor span{background:#7854bf}th,td{padding:8px;border:1px solid #bfd3ea}th{background:#edf5ff}</style>' +
          '<h1>VMObserve · 自主实验对比</h1><p>' + (verification ? '界面验证' : '自主练习') +
          ' · 仅核对预测与所选记录，不计成绩。</p>' + summary.replace('<details>', '<details open>') + attachment +
          '<h2>我的解释与下一次复验</h2><p style="white-space:pre-wrap">' + esc(explanation || '未填写') + '</p></html>',
          'vmobserve-design.html', 'text/html');
      });
    } catch (err) { if (request === revision) output.textContent = err.message; }
  }
  command.querySelector('button').addEventListener('click', compare);
  let previous = null;
  return (next, auto = false, submitted = false) => {
    waiting = false;
    report = next;
    invalidate();
    const series = verifiedSeries(next);
    const live = submitted && series.length > 0;
    const same = live && previous && previous.body === stripStep(code()) &&
      previous.kernel === next.environment.kernel && previous.page === next.environment.page_bytes &&
      previous.count === series.length;
    mountTrace(get('[data-live-trace]'), next, live ? get('[data-page-guess]').value : '', same ? previous.series : null, live);
    if (live) {
      previous = {body:stripStep(code()), kernel:next.environment.kernel, page:next.environment.page_bytes,
        count:series.length, series:series.map(c => ({...c, run_id:next.run_id}))};
    }
    if (auto && plan) return compare();
  };
}
