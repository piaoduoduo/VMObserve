import {esc, kib, table} from './ui.js';

const phases = ['allocated','write_quarter','write_half','write_all'];
const names = ['申请后','写到 ¼','写到 ½','写完'];
const steps = [1,2,4,8];
const directive = /^#define COURSE_STEP_PAGES ([1248])\n/;

export const stripStep = code => code.replace(directive, '');
export const codeStep = code => Number(code.match(directive)?.[1] || 1);
export function withStep(code, step) {
  if (!steps.includes(step)) throw Error('步长只能选 1、2、4 或 8 页。');
  return '#define COURSE_STEP_PAGES ' + step + '\n' + stripStep(code);
}

export function verifiedSeries(report) {
  if (report?.data_origin !== 'real_execution' || report.integrity?.status !== 'verified'
      || report.status !== 'completed' || report.student_contract?.status !== 'passed') return [];
  return report.cases.filter(c => {
    const cond = c.data?.condition;
    return c.suite === 'course' && c.integrity === 'verified' && c.status === 'completed'
      && c.validation?.status === 'passed' && c.parameters?.course_code === 'student'
      && cond?.course_code === 'student' && cond.requested_kib === c.parameters.requested_kib
      && cond.page_bytes === report.environment?.page_bytes && cond.probe_version === 3
      && steps.includes(cond.step_pages) && phases.every((phase,i) => {
        const s = c.data.samples?.[i+1];
        return s?.phase === phase && s.mapping_present && [s.rss_kib,s.action_minor,s.written_positions]
          .every(n => Number.isSafeInteger(n) && n >= 0);
      });
  }).sort((a,b) => b.parameters.requested_kib - a.parameters.requested_kib || a.parameters.repeat - b.parameters.repeat);
}

function sampledPages(samples) {
  return [...new Set(samples.flatMap(s => s.pagemap?.entries?.map(e => e.page_index) || []))].sort((a,b) => a-b);
}
const entryAt = (s, page) => s.pagemap?.status === 'available'
  ? s.pagemap.entries.find(e => e.page_index === page) : null;
const bar = (value, max, type) => '<div class="trace-bar ' + type + '"><span style="width:' +
  (max ? 100 * value / max : 0) + '%"></span></div>' + value;

export function traceChart(c, page, guess = '') {
  const {condition:cond, samples} = c.data;
  const rows = samples.slice(1,5);
  const rss = Math.max(...rows.map(s => s.rss_kib)), faults = Math.max(...rows.map(s => s.action_minor));
  const entries = rows.map(s => entryAt(s,page));
  const first = entries.find(Boolean), last = entries[3];
  const address = first ? '页号 ' + page + ' · 虚拟页首 0x' + esc(first.vaddr) : '没有可用的页表抽样';
  const feedback = ['0','1'].includes(guess) && page === 1 && cond.requested_kib === 16384 && c.parameters.repeat === 1
    ? '<p class="tracker-feedback">你预测写完时 Present = ' + esc(guess) + '。' +
      (last ? '实测为 ' + Number(last.present) + '，' + (String(Number(last.present)) === guess ? '与预测一致。' : '与预测不同。请检查申请后这页是否已驻留。') : '缺少页表读数，无法判定。') + '</p>' : '';
  return `<p><strong>${address}</strong><br>malloc 返回 0x${esc(rows[0].address)} · 基础页 ${cond.page_bytes} B · 每 ${cond.step_pages} 页写一次，间隔 ${cond.page_bytes * cond.step_pages} B</p>
    ${feedback}
    <div class="table-wrap"><table><thead><tr><th>阶段</th><th>累计写入位置</th><th>该页按计划写过</th><th>Present</th><th>物理页框 PFN</th><th>映射 RSS（KiB）</th><th>本步次缺页</th></tr></thead>
    <tbody>${rows.map((s,i) => {
      const e = entries[i];
      const pfn = !e ? '缺数据' : !e.present ? (e.swapped ? '已换出' : '未驻留')
        : s.pagemap.pfn_access === 'visible' && e.pfn ? '0x' + esc(e.pfn) : '权限受限';
      return '<tr><th scope="row">' + names[i] + '</th><td>' + s.written_positions +
        '</td><td>' + (typeof e?.expected_written === 'boolean' ? e.expected_written ? '是' : '否' : '—') +
        '</td><td>' + (e ? Number(e.present) : '—') + '</td><td>' + pfn +
        '</td><td>' + bar(s.rss_kib,rss,'rss') + '</td><td>' + bar(s.action_minor,faults,'minor') + '</td></tr>';
    }).join('')}</tbody></table></div>
    <p>进度按计划位置数计算。对比同一页的 Present 位，0 表示采样时未驻留，1 表示驻留。蓝条是相交映射的总驻留量，紫条是进程当步的次缺页增量，两列分别缩放。不能把一次缺页归到某个抽样页。</p>
    <details><summary>核对四次页表原始值与进程号</summary>
      <p>PID ${esc(rows[0].pid)} · 页号从包含块首的虚拟页算起。原始值第 63 位是 Present。按计划写过由步长和累计位置推算，驻留状态从 pagemap 读取。</p>
      ${table(['阶段','pagemap 来源','原始值 / 缺失原因','本步主缺页'],rows.map((s,i) =>
        [names[i],s.pagemap?.source || '—',entries[i] ? '0x' + entries[i].raw_hex : s.pagemap?.reason || '未采到',s.action_major]))}
    </details>`;
}

export function mountTrace(host, report, guess, prior, live = false) {
  if (!host?.querySelector) return;
  host.replaceChildren();
  const cases = verifiedSeries(report);
  if (!cases.length) {
    if (report?.student_contract?.status === 'passed') host.textContent = '这份记录没有通过完整核验的新版页表采样。可查看下方已有结果，重新运行后再追踪页号。';
    return;
  }
  host.innerHTML = `<h3>从 C 写入追到页表</h3>
    <small>${live ? '刚提交的 C 代码 · 已核对源码' : '历史实测回放 · 不代表当前草稿'} · ${esc(report.run_id)} · ${esc(report.environment.kernel)}</small>
    <div class="practice-action"><label>选择实测组 <select data-series>${cases.map((c,i) =>
      '<option value="' + i + '">' + kib(c.parameters.requested_kib) + ' · 第 ' + c.parameters.repeat + ' 轮</option>').join('')}</select></label>
      <label>跟踪抽样页 <select data-sentinel></select></label></div>
    <div data-trace-body></div><div data-prior></div>`;
  const series = host.querySelector('[data-series]'), picker = host.querySelector('[data-sentinel]');
  if (!series?.addEventListener || !picker) return;
  const draw = () => {
    const c = cases[Number(series.value)];
    host.querySelector('[data-trace-body]').innerHTML = '<small>' + esc(c.id) + '</small>' +
      traceChart(c, picker.disabled ? -1 : Number(picker.value), guess);
    const old = prior?.find(x => x.parameters.requested_kib === c.parameters.requested_kib
      && x.parameters.repeat === c.parameters.repeat && x.data.condition.step_pages !== c.data.condition.step_pages);
    host.querySelector('[data-prior]').innerHTML = old ? '<h4>上一次与本次 · 同尺寸、同轮次、不同步长</h4>' +
      table(['运行','步长（页）','写入位置数','写完 RSS（KiB）','三个写入阶段次缺页合计'],[old,c].map((x,i) =>
        [i ? report.run_id : x.run_id,x.data.condition.step_pages,x.data.samples[4].written_positions,
         x.data.samples[4].rss_kib,x.data.samples.slice(2,5).reduce((n,s) => n+s.action_minor,0)])) +
      '<p>两次采集使用不同进程。重复实验，检查同一趋势是否再次出现。</p>' : '';
  };
  const reset = () => {
    const pages = sampledPages(cases[Number(series.value)].data.samples.slice(1,5));
    picker.innerHTML = pages.map(p => '<option>' + p + '</option>').join('');
    picker.disabled = !pages.length;
    if (pages.includes(1)) picker.value = '1';
    draw();
  };
  series.addEventListener('change',reset);
  picker.addEventListener('change',draw);
  reset();
}
