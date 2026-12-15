import {esc, kib} from './ui.js';
import {demandMeasurement} from './comparison-data.js';
import {groupBlocksIntoRegions, sequenceRssEquation} from './sequence-view.js';
import {formatHex, pagemapReportSummary} from './pagemap-view.js';

const sequencePhaseNames = {
  before_alloc: '申请前',
  alloc_1KiB: '申请 1 KiB',
  alloc_256KiB: '申请 256 KiB',
  alloc_1MiB: '第三次申请（1 MiB）',
  freed: '全部释放后'
};

function sequenceReading(sample, label) {
  const regions = groupBlocksIntoRegions(sample);
  const phaseLabel = sample.phase
    ? `${label}（${sequencePhaseNames[sample.phase] || sample.phase} · ${sample.phase}）`
    : label;
  const addresses = regions.map(region => {
    const pointers = region.blocks.filter(b => b.containsPointer).map(b => 'p' + b.num);
    const holder = pointers.length ? '（' + pointers.join('、') + '）' : '';
    return esc(region.start) + '–' + esc(region.end) + holder + '：' + esc(kib(region.rss_kib));
  });
  return '<p>' + esc(phaseLabel) + '，按映射去重的 RSS 为 ' + esc(sequenceRssEquation(sample, regions)) + '。' +
    (addresses.length ? '各段读数（地址范围）：' + addresses.join('，') + '。' : '') + '</p>';
}

function rowsFor(caseRecord) {
  const sample = caseRecord.samples?.[0];
  if (!sample) return '';
  if (caseRecord.suite === 'sequence') {
    if (caseRecord.stage !== 'comparison') return sequenceReading(sample, '本步采样');
    return caseRecord.samples.filter(row => row.phase === 'alloc_1MiB' || row.phase === 'freed')
      .map(row => sequenceReading(row, row.phase === 'freed' ? '全部释放后，按旧地址查找' : '第三次申请后'))
      .join('');
  }
  return '<dl>' + [
    ['采样阶段', sample.phase], ['累计写入位置', demandMeasurement(sample, 'count')],
    ...(sample.phase === 'freed' ? [['释放后旧地址处的映射', sample.mapping_present === true
      ? '仍有映射' : sample.mapping_present === false ? '未找到映射' : '未记录']] : []),
    ['目标映射 RSS（KiB）', demandMeasurement(sample, 'rss_kib')],
    ['匿名大页（KiB）', demandMeasurement(sample, 'huge_kib')],
    ['进程本步次缺页', demandMeasurement(sample, 'action_minor')],
    ['大页建议及返回值', caseRecord.policy && caseRecord.policy.policy + ' / ' + caseRecord.policy.result],
    ...(caseRecord.condition?.process_thp ? [
      ['进程级大页设置', caseRecord.condition.process_thp],
      ['进程级禁用读回', caseRecord.condition.process_thp_disabled]
    ] : []),
    ['VmFlags', sample.vm_flags?.join(' ')],
    ...(pagemapReportSummary(sample) ? [['页表项观测 (pagemap)', pagemapReportSummary(sample)]] : [])
  ].map(([name, value]) => '<dt>' + esc(name) + '</dt><dd>' + esc(value ?? '—') + '</dd>').join('') + '</dl>';
}

function pageHistory(evidence) {
  const trace = evidence.page_trace;
  if (!Number.isSafeInteger(evidence.page_index) || evidence.page_index < 0 ||
      !Array.isArray(trace?.rows) || !trace.rows.length) return '';
  const rows = trace.rows.map(row => {
    const present = row.present === true ? 'Present = 1' : row.present === false
      ? (row.swapped === true ? 'Present = 0，已换出' : 'Present = 0') : '该地址无采样';
    const written = row.expected_written === true ? '已写到' : row.expected_written === false ? '未写到' : '未记录';
    return '<tr><th scope="row">' + esc(row.label) + '</th><td>' + present + '</td><td>' + written + '</td></tr>';
  });
  return '<h3>跟踪抽样页 #' + evidence.page_index + '</h3><p>虚拟地址 <code>' + esc(formatHex(trace.vaddr)) +
    '</code>。只列出截至本步的采样。释放后不再读取旧指针。</p>' +
    '<table><thead><tr><th>阶段</th><th>驻留状态</th><th>实验循环是否已写到</th></tr></thead><tbody>' +
    rows.join('') + '</tbody></table><p>Present = 1 表示采样时已驻留。写入一栏按实验循环的覆盖范围判断。</p>';
}

export function learningReport(entries, {verification = false} = {}) {
  const page = entries.map(({evidence, prediction, observation, explanation}) => {
    const lab = evidence.topic === 'sequence' ? '3.2 连续 malloc' : '3.3 按需调页';
    const env = evidence.environment || {};
    const conditions = [
      Number.isFinite(env.page_bytes) ? '基础页 ' + env.page_bytes + ' 字节' : null,
      env.thp_enabled ? '系统 THP ' + env.thp_enabled : null
    ].filter(Boolean);
    return '<section><h2>' + lab + ' · 第 ' + (evidence.step_index + 1) + ' 步</h2>' +
      '<p>运行编号 <code>' + esc(evidence.run_id) + '</code> · ' + esc(env.distribution || '系统未记录') + ' · ' +
      esc(env.kernel || '内核未记录') + ' · ' + esc(env.execution_context || '执行环境未记录') + '</p>' +
      (conditions.length ? '<p>' + esc(conditions.join(' · ')) + '</p>' : '') +
      '<p>报告 SHA-256 <code>' + esc(evidence.report_sha256) + '</code></p>' +
      '<p>校验状态 ' + esc(evidence.integrity?.status || '未记录') + ' · 数据来源 ' + esc(evidence.data_origin || '未记录') + '</p>' +
      [['我的预测', prediction], ['我的观测与原文依据', observation], ['解释与复验', explanation]].map(([name, value]) =>
        '<h3>' + name + '</h3><p class="answer">' + esc(value || '待填写') + '</p>').join('') +
      pageHistory(evidence) + '<h3>采样与复核</h3>' + evidence.cases.map(item => {
        const artifacts = Object.values(item.artifacts || {}).map(path => '<li><code>' + esc(path) + '</code>' +
          (item.artifact_sha256?.[path] ? ' · SHA-256 <code>' + esc(item.artifact_sha256[path]) + '</code>' : '') + '</li>');
        return '<article><h4>' + esc(item.case_id) + '</h4>' +
          '<p>检查结果 ' + esc(item.validation?.status || '未记录') + '</p>' + rowsFor(item) +
          '<ul>' + artifacts.join('') + '</ul></article>';
      }).join('') + '</section>';
  }).join('');
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>VMObserve 实验报告</title><style>body{font:16px/1.65 system-ui,sans-serif;max-width:820px;margin:40px auto;padding:0 20px;color:#152139}' +
    'section{border-top:1px solid #b9c6d7;margin-top:24px}article{background:#f2f6fb;padding:8px 16px;margin:12px 0;break-inside:avoid}' +
    'table{border-collapse:collapse;width:100%}th,td{text-align:left;border:1px solid #b9c6d7;padding:6px}thead{background:#e6efff}code{overflow-wrap:anywhere}dt{font-weight:600}dd{margin:0 0 8px}.answer{white-space:pre-wrap;overflow-wrap:anywhere}h4{margin:8px 0}</style>' +
    '<h1>VMObserve 实验报告</h1><p>' + (verification ? '界面验证记录' : '学习者记录') + ' · 个人解释未评分</p>' +
    page + '</html>';
}
