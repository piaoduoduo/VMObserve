import assert from 'node:assert/strict';
import {test} from 'node:test';
import {matchWorksheetEvidence, mergeWorksheetArchive, worksheetBackupDrafts, worksheetBackupSchema, worksheetDraftId} from '../work/vmobserve/web/worksheet-archive.js';

const text = {prediction: '先预测', explanation: '依据原文解释', result_notes: '读数', own_trial: '', extension: ''};
const evidence = {selected_record: 'local--original', run_id: 'original', case_id: 'course-256-2',
  report_sha256: 'a'.repeat(64), source_sha256: {'probe.c': 'b'.repeat(64)},
  repeat: 2, requested_kib: 256, course_code: 'student', phase: 'write_half'};
const record = {...text, saved_at: '2026-12-06T12:00:00Z', evidence,
  answer_origin: 'learner_notes', assessment: 'not_graded'};
const archive = () => structuredClone({schema_version: 'vmobserve.worksheet/v1', ...text,
  answer_origin: 'learner_notes', assessment: 'not_graded', records: [record],
  draft_selected_evidence: evidence, updated_at: '2026-12-06T12:01:00Z'});
const empty = () => ({records: [], drafts: {}});
const report = () => ({original_report_sha256: evidence.report_sha256, run_id: evidence.run_id,
  data_origin: 'real_execution', integrity: {status: 'verified'}, sources: evidence.source_sha256,
  student_contract: {status: 'passed'}, cases: [{id: evidence.case_id, suite: 'course',
    integrity: 'verified', validation: {status: 'passed'}, parameters: {repeat: 2, requested_kib: 256, course_code: 'student'},
    data: {samples: [{phase: 'write_half'}]}}]});

test('worksheet checks the sampled address and both readings against the original stage', () => {
  const source = report();
  const page = {page_index: 0, vaddr: 'abc000', present: true, swapped: false, expected_written: false};
  const item = source.cases[0];
  item.suite = 'demand512';
  item.data.samples[0].pagemap = {status: 'available', entries: [page]};
  const check = tracked_page => matchWorksheetEvidence(source, {...evidence, tracked_page});
  assert.equal(check(page), item);
  for (const change of [{page_index: 1}, {present: false}, {vaddr: 'abc001'}, {expected_written: true}]) {
    assert.throws(() => check({...page, ...change}), /页号、地址或读数/);
  }
  for (const change of [{page_index: true}, {present: 1}, {vaddr: '<tag>'}, {swapped: true}]) {
    assert.throws(() => check({...page, ...change}), /不完整/);
  }
  item.data.samples[0].pagemap.status = 'unavailable';
  assert.throws(() => check(page), /页号、地址或读数/);
});

test('two sampled pages keep independent drafts across imports, including old case-only keys', () => {
  const sample = i => ({...evidence, case_id:'demand512-1', course_code:null, tracked_page:{
    page_index:i, vaddr:i===1?'a000':'c000', present:true, swapped:false, expected_written:i===1}});
  const first = sample(1), second = sample(32768);
  const one = worksheetDraftId(first), other = worksheetDraftId(second);
  assert.notEqual(one, other);
  const local = empty();
  local.drafts[other] = {...text, phase:second.phase, prediction:'B 段', evidence:second};
  const file = {...archive(), draft_selected_evidence:first};
  const merged = mergeWorksheetArchive(local, file, 'learner_notes');
  assert.deepEqual(merged.restoredDrafts, [one]);
  assert.equal(merged.notes.drafts[other].prediction, 'B 段');
  const backup = {...file, schema_version:worksheetBackupSchema, other_drafts:worksheetBackupDrafts(merged.notes.drafts, one)};
  assert.deepEqual(Object.keys(backup.other_drafts), [other]);
  const restored = mergeWorksheetArchive(empty(), backup, 'learner_notes');
  assert.equal(restored.notes.drafts[other].prediction, 'B 段');
  const oldKey = worksheetDraftId({...second, tracked_page:undefined});
  backup.other_drafts = {[oldKey]:local.drafts[other]};
  assert.equal(mergeWorksheetArchive(empty(), backup, 'learner_notes').notes.drafts[other].prediction, 'B 段');
  backup.other_drafts = {[other]:{...local.drafts[other], evidence:first}};
  assert.throws(() => mergeWorksheetArchive(empty(), backup, 'learner_notes'));
});

test('existing v1 course exports restore their own case and phase, without modifying the input', () => {
  const local = empty(), file = archive();
  const result = mergeWorksheetArchive(local, file, 'learner_notes');
  assert.equal(result.notes.records.length, 1);
  assert.equal(result.notes.drafts[worksheetDraftId(evidence)].phase, 'write_half');
  assert.deepEqual(result.notes.drafts[worksheetDraftId(evidence)].evidence, evidence);
  assert.deepEqual(local, empty());
  result.notes.records[0].prediction = '改动副本';
  assert.equal(file.records[0].prediction, text.prediction);
});

test('repeated imports deduplicate records even when JSON key order differs and preserve local drafts', () => {
  const local = mergeWorksheetArchive(empty(), archive(), 'learner_notes').notes;
  local.drafts[worksheetDraftId(evidence)].prediction = '本地尚未导出的修改';
  const file = archive();
  file.records[0].evidence = Object.fromEntries(Object.entries(evidence).reverse());
  const result = mergeWorksheetArchive(local, file, 'learner_notes');
  assert.equal(result.addedRecords, 0);
  assert.equal(result.duplicates, 1);
  assert.equal(result.keptDrafts, 1);
  assert.equal(result.notes.drafts[worksheetDraftId(evidence)].prediction, '本地尚未导出的修改');
});

test('import preserves a locally selected different phase even before text is typed, while restoring same-phase text', () => {
  const id = worksheetDraftId(evidence);
  const diffPhaseLocal = empty();
  diffPhaseLocal.drafts[id] = {
    prediction: '', explanation: '', result_notes: '', own_trial: '', extension: '',
    phase: 'write_quarter', evidence: {...evidence, phase: 'write_quarter'}
  };
  const kept = mergeWorksheetArchive(diffPhaseLocal, archive(), 'learner_notes');
  assert.equal(kept.keptDrafts, 1);
  assert.deepEqual(kept.restoredDrafts, []);
  assert.equal(kept.notes.drafts[id].phase, 'write_quarter');
  assert.equal(kept.notes.drafts[id].prediction, '');

  const samePhaseLocal = empty();
  samePhaseLocal.drafts[id] = {
    prediction: '', explanation: '', result_notes: '', own_trial: '', extension: '',
    phase: 'write_half', evidence: {...evidence, phase: 'write_half'}
  };
  const restored = mergeWorksheetArchive(samePhaseLocal, archive(), 'learner_notes');
  assert.equal(restored.keptDrafts, 0);
  assert.deepEqual(restored.restoredDrafts, [id]);
  assert.equal(restored.notes.drafts[id].phase, 'write_half');
  assert.equal(restored.notes.drafts[id].prediction, text.prediction);
});

test('import does not attach an unbound legacy draft or another case to the current evidence', () => {
  const file = archive();
  file.draft_selected_evidence = null;
  const local = empty();
  local.drafts[worksheetDraftId(evidence)] = {...text, prediction: '当前案例草稿'};
  const result = mergeWorksheetArchive(local, file, 'learner_notes');
  assert.equal(result.draftId, 'unbound');
  assert.equal(result.notes.drafts.unbound.prediction, text.prediction);
  assert.equal(result.notes.drafts[worksheetDraftId(evidence)].prediction, '当前案例草稿');
});

test('complete backup restores multiple cases and preserves local text and legacy draft identities', () => {
  const otherEvidence = {...evidence, case_id: 'course-1-1', requested_kib: 1, phase: 'allocated'};
  const legacyId = worksheetDraftId({...evidence, case_id: 'legacy-case'});
  const currentId = worksheetDraftId(evidence), otherId = worksheetDraftId(otherEvidence);
  const local = empty();
  local.drafts[currentId] = {...text, phase: 'write_half', evidence};
  local.drafts[otherId] = {...text, prediction: '小块草稿', phase: 'allocated', evidence: otherEvidence};
  local.drafts[legacyId] = {prediction: '旧草稿', phase: 'write_all'};
  local.drafts.unbound = {prediction: '尚未选实验'};
  const file = {...archive(), schema_version: worksheetBackupSchema, other_drafts: worksheetBackupDrafts(local.drafts, currentId)};
  assert.deepEqual(Object.keys(file.other_drafts), [otherId, legacyId, 'unbound']);

  const fresh = mergeWorksheetArchive(empty(), file, 'learner_notes');
  assert.equal(fresh.restoredDrafts.length, 4);
  assert.equal(fresh.notes.drafts[otherId].prediction, '小块草稿');
  assert.equal(fresh.notes.drafts[legacyId].phase, 'write_all');
  assert.equal(fresh.notes.drafts.unbound.prediction, '尚未选实验');

  fresh.notes.drafts[otherId].prediction = '本机修改';
  const again = mergeWorksheetArchive(fresh.notes, file, 'learner_notes');
  assert.equal(again.restoredDrafts.length, 0);
  assert.equal(again.keptDrafts, 4);
  assert.equal(again.notes.drafts[otherId].prediction, '本机修改');

  file.other_drafts[otherId].evidence.case_id = 'wrong-case';
  assert.throws(() => mergeWorksheetArchive(empty(), file, 'learner_notes'));
});

test('wrong archive types, origins and malformed bindings are rejected before merging', () => {
  for (const change of [
    file => { file.schema_version = 'vmobserve.replay-notes/v1'; },
    file => { file.answer_origin = 'ui_verification'; },
    file => { file.records[0].answer_origin = 'ui_verification'; },
    file => { file.draft_selected_evidence.phase = 'unknown'; },
    file => { file.records[0].evidence.report_sha256 = 'wrong'; },
    file => { file.records[0].evidence.repeat = true; },
    file => { file.records[0].evidence.selected_record = 'local--../../other'; },
    file => { file.prediction = {}; },
    file => { file.records[0].explanation = 'x'.repeat(100001); },
    file => { file.records = Array(10001).fill(file.records[0]); },
  ]) {
    const file = archive(), local = empty();
    change(file);
    assert.throws(() => mergeWorksheetArchive(local, file, 'learner_notes'));
    assert.deepEqual(local, empty());
  }
});

test('returning to evidence requires the original hash, source, case, phase, parameters and student grade', () => {
  assert.equal(matchWorksheetEvidence(report(), evidence).id, evidence.case_id);
  // The local directory may have been renamed; it does not change the original report identity.
  assert.equal(matchWorksheetEvidence(report(), {...evidence, selected_record: 'external--renamed'}).id, evidence.case_id);
  for (const change of [
    value => { value.original_report_sha256 = 'c'.repeat(64); },
    value => { value.sources = {}; },
    value => { value.cases[0].id = 'other-case'; },
    value => { value.cases[0].parameters.repeat = 1; },
    value => { value.cases[0].data.samples = [{phase: 'write_all'}]; },
    value => { value.integrity.status = 'failed'; },
    value => { value.student_contract.status = 'failed'; },
    value => { value.cases[0].validation.status = 'deviation'; },
  ]) {
    const value = report();
    change(value);
    assert.throws(() => matchWorksheetEvidence(value, evidence));
  }
});
