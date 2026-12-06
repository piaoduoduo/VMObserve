// Course worksheet archives retain the original evidence; importing never rebinds an answer.
export const worksheetFields = ['prediction', 'explanation', 'result_notes', 'own_trial', 'extension'];
const phases = new Set(['before_alloc', 'allocated', 'write_quarter', 'write_half', 'write_all', 'freed']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const name = value => typeof value === 'string' && value.length > 0 && value.length <= 300
  && !['.', '..'].includes(value) && !/[/\\:\x00-\x1f]/.test(value);
const stable = value => JSON.stringify(value, (_, item) => object(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const clone = value => JSON.parse(JSON.stringify(value));
const fail = () => { throw new Error('课程笔记的内容或证据绑定不完整，未导入任何内容。'); };

export function worksheetDraftId(evidence) {
  return evidence ? 'evidence:' + JSON.stringify([evidence.report_sha256, evidence.case_id]) : 'unbound';
}

export function worksheetHasText(value) {
  return worksheetFields.some(field => typeof value?.[field] === 'string' && value[field].trim());
}

function validateEvidence(evidence) {
  if (!object(evidence) || !name(evidence.run_id) || !name(evidence.case_id) || !hash(evidence.report_sha256)
      || (evidence.phase !== null && !phases.has(evidence.phase))) fail();
  if ('selected_record' in evidence) {
    const id = evidence.selected_record;
    if (typeof id !== 'string' || !id.includes('--') || !name(id)) fail();
  }
  if ('repeat' in evidence && (!Number.isSafeInteger(evidence.repeat) || evidence.repeat < 1)) fail();
  if ('requested_kib' in evidence && (typeof evidence.requested_kib !== 'number'
      || !Number.isFinite(evidence.requested_kib) || evidence.requested_kib <= 0)) fail();
  if ('course_code' in evidence && ![null, 'reference', 'student'].includes(evidence.course_code)) fail();
  if ('source_sha256' in evidence && (!object(evidence.source_sha256)
      || Object.keys(evidence.source_sha256).length > 1000
      || !Object.values(evidence.source_sha256).every(hash))) fail();
}

function validateText(value) {
  if (!object(value) || !worksheetFields.every(field => typeof value[field] === 'string'
      && value[field].length <= 100000)) fail();
}

export function mergeWorksheetArchive(notes, archive, origin) {
  if (!object(archive) || archive.schema_version !== 'vmobserve.worksheet/v1') {
    throw new Error('这不是课程笔记文件，请选择“导出笔记交给老师”生成的 JSON。');
  }
  if (archive.answer_origin !== origin || archive.assessment !== 'not_graded') {
    throw new Error('个人课程笔记与界面检查笔记分别导入，请切换到对应页面。');
  }
  if (!Array.isArray(archive.records) || archive.records.length > 10000) fail();
  validateText(archive);
  if (archive.draft_selected_evidence !== null) validateEvidence(archive.draft_selected_evidence);
  for (const record of archive.records) {
    validateText(record);
    if (record.answer_origin !== origin || record.assessment !== 'not_graded'
        || typeof record.saved_at !== 'string' || !Number.isFinite(Date.parse(record.saved_at))) fail();
    validateEvidence(record.evidence);
  }
  // Prepare the entire replacement before the caller performs one atomic localStorage write.
  const next = clone(notes);
  next.records = [...new Map(next.records.map(record => [stable(record), record])).values()];
  const known = new Set(next.records.map(stable));
  let addedRecords = 0, duplicates = 0;
  for (const record of archive.records) {
    const id = stable(record);
    if (known.has(id)) { duplicates++; continue; }
    known.add(id);
    next.records.push(clone(record));
    addedRecords++;
  }
  if (next.records.length > 10000) throw new Error('合并后超过 10,000 条课程笔记，未导入任何内容。');
  const evidence = archive.draft_selected_evidence;
  const id = worksheetDraftId(evidence);
  const keptDraft = worksheetHasText(next.drafts[id]);
  if (!keptDraft) {
    next.drafts[id] = {...Object.fromEntries(worksheetFields.map(field => [field, archive[field]])),
      phase: evidence?.phase || '', evidence: clone(evidence),
      updated_at: typeof archive.updated_at === 'string' ? archive.updated_at : archive.exported_at};
  }
  return {notes: next, addedRecords, duplicates, keptDraft, draftId: id, evidence};
}

export function matchWorksheetEvidence(report, evidence) {
  validateEvidence(evidence);
  if (report.original_report_sha256 !== evidence.report_sha256 || report.run_id !== evidence.run_id) {
    throw new Error('原报告哈希与笔记不一致，请核对对应实测。笔记仍可查看和导出。');
  }
  if (report.integrity?.status !== 'verified' || report.data_origin !== 'real_execution') {
    throw new Error('这份实测尚未通过原文核验，保留笔记但暂不打开引用。');
  }
  const matches = report.cases.filter(item => item.id === evidence.case_id);
  const c = matches[0];
  if (matches.length !== 1 || !['course', 'demand512'].includes(c.suite) || c.integrity !== 'verified'
      || !['passed', 'deviation'].includes(c.validation?.status) || !c.data?.samples?.length) {
    throw new Error('原报告中没有可核验的对应案例。笔记内容已保留。');
  }
  const expected = {repeat: c.parameters.repeat,
    requested_kib: c.parameters.requested_kib ?? c.data.condition.bytes / 1024,
    course_code: c.parameters.course_code ?? c.data.condition?.course_code ?? null};
  for (const [field, value] of Object.entries(expected)) {
    if (field in evidence && evidence[field] !== value) throw new Error('笔记引用的实验参数与原报告不一致。');
  }
  if (expected.course_code === 'student'
      && (report.student_contract?.status !== 'passed' || c.validation.status !== 'passed')) {
    throw new Error('这份学生实测尚未通过判题或阶段校验。');
  }
  if ('source_sha256' in evidence && stable(evidence.source_sha256) !== stable(report.sources)) {
    throw new Error('笔记引用的源码哈希与原报告不一致。');
  }
  if (evidence.phase !== null && c.data.samples.filter(sample => sample.phase === evidence.phase).length !== 1) {
    throw new Error('原报告中找不到笔记引用的阶段。');
  }
  return c;
}
