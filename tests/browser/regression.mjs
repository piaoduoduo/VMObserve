// Software regression against historical samples; never a learner trial or new Linux collection.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {access, copyFile, mkdir, readFile, readdir, stat, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {delimiter, dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const {values: args} = parseArgs({options: {
  'base-url': {type: 'string'}, output: {type: 'string'},
  'student-record': {type: 'string'},
  'browser-executable': {type: 'string'}, 'downloads-dir': {type: 'string'}
}});
const output = resolve(args.output || '');
const base = args['base-url'];
if (!args.output || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base || '')) throw Error('A new --output and loopback --base-url are required');
await mkdir(output); // Never replace evidence from a previous run.
const downloads = resolve(args['downloads-dir'] || join(homedir(), 'Downloads'));
const profile = join(output, 'profile');
const here = dirname(fileURLToPath(import.meta.url));
const marker = 'VMOBSERVE_UI_CHECK_' + new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') + '_' + randomUUID().slice(0, 8);
const plan = ['featured_pagemap_links', 'synthetic_rerun_busy', 'sequence_source_controls',
  'demand_tracker_preserves_notes', 'record_switching_and_restore', 'replay_exports',
  'cow_thp_sources', 'worksheet_save_download', 'worksheet_import_round_trip', 'collection_cancel_recovery'];
const result = {schema_version: 'vmobserve.browser-regression/v1', status: 'failed', marker,
  started_at: new Date().toISOString(), new_linux_sampling: false, independent_learner_trial: false,
  checks: [], page_errors: [], console_errors: [], requests_failed: [], navigation: [], downloads: [], headless: false,
  protection_bypass_used: false, CDP_noDefaults: true};
let browser, child, page;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function exists(path) { try { await access(path); return true; } catch { return false; } }

async function executable() {
  const candidates = args['browser-executable'] ? [resolve(args['browser-executable'])] : process.platform === 'win32'
    ? [join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
       join(process.env.PROGRAMFILES || 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe'),
       join(process.env.LOCALAPPDATA || '', 'Microsoft/Edge/Application/msedge.exe')]
    : process.platform === 'darwin'
      ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : (process.env.PATH || '').split(delimiter).flatMap(dir => ['microsoft-edge', 'chromium', 'google-chrome'].map(name => join(dir, name)));
  for (const path of candidates) if (await exists(path)) return path;
  throw Object.assign(Error('Installed Edge/Chromium missing; use --browser-executable'), {blocked: true});
}

async function check(name, action) {
  const entry = {name, started_at: new Date().toISOString()};
  result.checks.push(entry);
  try { entry.detail = await action(); entry.status = 'passed'; }
  catch (error) { entry.status = 'failed'; entry.error = String(error.stack || error); throw error; }
  finally { entry.finished_at = new Date().toISOString(); }
}

async function screenshot(name) {
  await page.bringToFront();
  await page.screenshot({path: join(output, name + '.png'), animations: 'disabled', timeout: 20000});
  return name + '.png';
}

async function open(path) {
  const target = new URL(base + path);
  // Independent scenarios must not reuse an asynchronously rendering hash-only navigation.
  target.searchParams.set('regression_visit', String(result.navigation.length + 1));
  await page.goto(target.href);
  await page.locator('#content').waitFor({state: 'visible'});
  result.navigation.push({requested: target.href, landed: page.url()});
}

async function legacyCheck(filename) {
  // These two trusted, repository-owned files are also usable with Playwright CLI run-code.
  const source = await readFile(join(here, filename), 'utf8');
  const action = new vm.Script('(' + source + ')', {filename}).runInThisContext();
  return action(page);
}

async function download(prefix, artifact, click, validate) {
  const matching = async () => (await readdir(downloads)).filter(name => name.startsWith(prefix) && !name.endsWith('.crdownload'));
  const before = new Set(await matching());
  const clickedAt = new Date().toISOString();
  await click();
  const start = Date.now();
  while (Date.now() - start < 30000) {
    for (const name of await matching()) {
      if (before.has(name)) continue;
      const path = join(downloads, name);
      try {
        if (await exists(path + '.crdownload')) continue;
        const bytes = await readFile(path);
        if (!bytes.length || !validate(bytes)) continue;
        const info = await stat(path);
        const target = join(output, 'downloads', artifact);
        await mkdir(dirname(target), {recursive: true});
        await copyFile(path, target);
        assert.equal(sha(await readFile(target)), sha(bytes));
        const receipt = {original_name: name, original_path: path, artifact: 'downloads/' + artifact,
          bytes: bytes.length, sha256: sha(bytes), clicked_at: clickedAt,
          created_at: info.birthtime.toISOString(), modified_at: info.mtime.toISOString(),
          observed_at: new Date().toISOString(), preexisting_file_reused: false};
        result.downloads.push(receipt);
        return bytes;
      } catch (error) {
        if (['ENOENT', 'EBUSY', 'EPERM'].includes(error.code) || error instanceof SyntaxError) continue;
        throw error;
      }
    }
    await pause(150);
  }
  throw Error('No new matching file in the default Downloads directory; no security bypass or forced download was attempted');
}

const demandId = 'example--20261126T124107.942264Z';
const demandPath = '/?verification=1#run=' + demandId + '&topic=group3&case=0&step=2';
try {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Object.assign(Error('Node.js 22+ required'), {blocked: true});
  let chromium;
  try { ({chromium} = await import('playwright-core')); }
  catch { throw Object.assign(Error('Run npm ci --prefix tests/browser to install the pinned development dependency'), {blocked: true}); }
  result.playwright_core_version = JSON.parse(await readFile(join(here, 'node_modules/playwright-core/package.json'), 'utf8')).version;
  if (!await exists(downloads)) throw Object.assign(Error('Default Downloads directory missing; specify --downloads-dir'), {blocked: true});
  const binary = await executable();
  await mkdir(profile);
  const flags = ['--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--window-size=1440,1080', 'about:blank'];
  result.browser_executable = binary;
  result.launch_arguments = flags;
  result.default_download_directory = downloads;
  child = spawn(binary, flags, {stdio: 'ignore', windowsHide: false});
  let spawnError;
  child.on('error', error => { spawnError = error; });
  let endpoint;
  for (let i = 0; i < 200; i++) {
    if (spawnError) throw Object.assign(spawnError, {blocked: true});
    try {
      const [port, socket] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
      if (/^\d+$/.test(port) && socket?.startsWith('/devtools/browser/')) {
        endpoint = 'ws://127.0.0.1:' + port + socket;
        break;
      }
    } catch {}
    await pause(100);
  }
  if (!endpoint) throw Object.assign(Error('Visible browser did not expose its debugging endpoint'), {blocked: true});
  // noDefaults leaves browser download settings intact; never call setDownloadBehavior.
  browser = await chromium.connectOverCDP(endpoint, {noDefaults: true, timeout: 15000});
  result.browser_version = browser.version();
  const context = browser.contexts()[0];
  page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(10000);
  const focus = await context.newCDPSession(page);
  await focus.send('Emulation.setFocusEmulationEnabled', {enabled: true});
  result.focus_emulation = true; // Stabilize animation frames without changing downloads.
  await page.bringToFront();
  page.on('pageerror', error => result.page_errors.push(String(error)));
  page.on('requestfailed', request => result.requests_failed.push({url: request.url(), error: request.failure()?.errorText}));
  page.on('console', message => { if (message.type() === 'error') result.console_errors.push(message.text()); });
  await page.setViewportSize({width: 1280, height: 900});
  await open('/?verification=1');
  await check(plan[0], () => legacyCheck('featured-pagemap.js'));
  await check(plan[1], () => legacyCheck('lesson-rerun.js'));
  await check(plan[2], async () => {
    await open('/labs/3.2?verification=1');
    await page.locator('.code-trace-panel').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('verification'), '1');
    await open('/?verification=1#run=example--20261118T013159.221864Z&topic=sequence&case=0&step=3');
    const panel = page.locator('.code-trace-panel');
    await panel.locator('summary').click();
    assert.equal(await panel.evaluate(node => node.open), true);
    assert.match(await panel.innerText(), /malloc/);
    assert.equal(await page.locator('#toggle-runs').isVisible(), true);
    assert.equal(await page.locator('#export').isVisible(), true);
    const source = await screenshot('01-sequence-source');
    await page.locator('details:has([data-compare-merge]) > summary').last().click();
    assert.match(await page.locator('.mmap-evidence').innerText(), /p2 对应的 mmap[\s\S]*p3 对应的 mmap/);
    await page.locator('[data-compare-merge]').click();
    const boundary = page.locator('#raw-dialog .raw-locate-banner');
    await boundary.waitFor();
    assert.match(await boundary.innerText(), /p3 对应的 mmap.*p2 对应的区间起点 0x7f9c965ef000/);
    await page.locator('#close-dialog').click();
    const lastStep = page.locator('.seq-steps button').last();
    await lastStep.click();
    await page.locator('[data-guess-region="same"]').click();
    await page.locator('.history-trial a').click();
    await page.locator('.pointer-values').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('verification'), '1');
    await lastStep.click();
    await page.locator('.seq-navigation a').click();
    await page.locator('#memory-heading').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('verification'), '1');
    await open('/?verification=1#run=example--20261118T013159.221864Z&topic=group3&case=5&step=2');
    const notes = page.locator('#replay-notes');
    await page.getByRole('button', {name: /记下实验结果/}).click();
    assert.equal(await notes.evaluate(node => node.open), true);
    assert.match(await notes.locator(':scope > .detail-copy').first().innerText(), /stack-overflow-512-1 · 第 3 步/);
    assert.match(await notes.innerText(), /栈上限 512 KiB.*第 48 层.*终止信号 11/);
    await notes.locator('[data-note-field="observation"]').fill(marker + ' stack status');
    await notes.locator('[data-note-action="save"]').click();
    await notes.locator('.note-status').filter({hasText: '已保存独立笔记'}).waitFor();
    await page.reload();
    await page.locator('[data-open-notes]').click();
    assert.equal(await notes.locator('[data-note-field="observation"]').inputValue(), marker + ' stack status');
    return {screenshot: source, stack_outcome_note: true};
  });
  await check(plan[3], async () => {
    // VM-01 could not find Next without scrolling on the first demand-paging step.
    const firstStep = [];
    for (const viewport of [{width:1280, height:720}, {width:390, height:844}]) {
      await page.setViewportSize(viewport);
      await open('/?verification=1#run=' + demandId + '&topic=group3&case=0&step=0');
      const next = page.locator('.seq-navigation [data-replay-direction="next"]');
      await next.waitFor();
      assert.equal(await next.getAttribute('data-course-step'), '1');
      // Playwright's click auto-scrolls. Check the actual hit target first.
      const reachable = await next.evaluate(button => {
        const {left, right, top, bottom} = button.getBoundingClientRect();
        const center = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && button.contains(center);
      });
      assert(reachable, 'Next is outside the initial viewport or covered at ' + viewport.width);
      const capture = await screenshot('vm01-first-step-' + viewport.width);
      await next.click();
      await page.locator('.seq-navigation .replay-progress').filter({hasText:'第 2 / 6 步'}).waitFor();
      firstStep.push({...viewport, next_visible: true, opened_step: 2, screenshot: capture});
    }
    await page.setViewportSize({width:1280, height:900});
    await open(demandPath);
    const tracker = page.locator('#demand-page-tracker');
    await tracker.waitFor();
    await page.locator('#replay-notes > summary').click();
    await page.locator('[data-note-field="prediction"]').fill(marker + ' Agent UI verification');
    await page.locator('.replay-comparison > summary').click();
    const comparison = await page.locator('.comparison-run').inputValue();
    const current = await tracker.locator('[aria-pressed="true"]').getAttribute('data-track-page');
    await tracker.locator('[data-track-page="32768"]').click();
    const after = await tracker.locator('[aria-pressed="true"]').getAttribute('data-track-page');
    assert.notEqual(after, current);
    assert.equal(after, '32768');
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('page'), after);
    assert.equal(await page.locator('[data-note-field="prediction"]').inputValue(), marker + ' Agent UI verification');
    assert.equal(await page.locator('.replay-comparison').evaluate(node => node.open), true);
    assert.equal(await page.locator('.comparison-run').inputValue(), comparison);
    await page.locator('[data-note-field="observation"]').fill('Agent UI verification of historical measured data.');
    await page.locator('[data-note-field="explanation"]').fill('Not an independent student answer.');
    await page.locator('[data-note-action="save"]').click();
    await page.locator('.note-status').filter({hasText: '已保存独立笔记'}).waitFor();
    await page.reload();
    await tracker.waitFor();
    assert.equal(await tracker.locator('[aria-pressed="true"]').getAttribute('data-track-page'), after);
    await page.locator('#replay-notes > summary').click();
    assert.equal(await page.locator('[data-note-field="prediction"]').inputValue(), marker + ' Agent UI verification');
    return {vm01: firstStep, page_before: current, page_after: after, note_survived_reload: true, screenshot: await screenshot('02-tracker-notes')};
  });
  await check(plan[4], async () => {
    await page.locator('#toggle-runs').click();
    const other = 'example--20261118T013159.221864Z';
    const row = page.locator('[data-run="' + other + '"]');
    for (const section of await page.locator('#runs details').filter({has: row}).all()) {
      if (!await section.evaluate(node => node.open)) await section.locator(':scope > summary').click();
    }
    await row.click();
    await page.waitForFunction(id => new URLSearchParams(location.hash.slice(1)).get('run') === id, other);
    await page.locator('#replay-notes > summary').click();
    await page.locator('.note-library > summary').click();
    await page.locator('.note-card').filter({hasText: marker + ' Agent UI verification'}).locator('[data-note-replay]').click();
    await page.locator('[data-track-page="32768"][aria-pressed="true"]').waitFor();
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('run'), demandId);
    await page.locator('#replay-notes > summary').click();
    assert.equal(await page.locator('[data-note-field="prediction"]').inputValue(), marker + ' Agent UI verification');
    await page.setViewportSize({width: 390, height: 844});
    assert.equal(await page.locator('#toggle-runs').isVisible(), true);
    await screenshot('03-narrow-replay');
    await page.setViewportSize({width: 1280, height: 900});
    return {switched_to: other, restored_to: demandId, narrow_viewport: [390, 844]};
  });
  await check(plan[5], async () => {
    const bytes = await download('vmobserve-replay-notes', 'vmobserve-replay-notes.json',
      () => page.locator('[data-note-action="export"]').click(), data => data.toString().includes(marker));
    const archive = JSON.parse(bytes);
    assert.equal(archive.schema_version, 'vmobserve.replay-notes/v1');
    assert.equal(archive.answer_origin, 'ui_verification');
    const demand = archive.records.find(r => r.prediction.includes(marker));
    assert.equal(demand.assessment, 'not_graded');
    assert.equal(demand.evidence.page_index, 32768);
    assert.equal(new URLSearchParams(new URL(demand.evidence.replay_url).hash.slice(1)).get('page'), '32768');
    const stack = archive.records.find(r => r.observation === marker + ' stack status');
    assert.equal(stack.evidence.cases[0].stage, 'outcome');
    assert.equal(stack.evidence.cases[0].outcome.signal, 11);
    assert.equal(stack.evidence.cases[0].samples[0].count, 48);
    assert.deepEqual(stack.evidence.case_ids, ['stack-overflow-512-1']);
    await download('vmobserve-learning-report', 'vmobserve-learning-report.html',
      () => page.locator('[data-note-action="report"]').click(), data => data.toString().includes(marker));
    return {download_count: 2, screenshot: await screenshot('04-replay-exported')};
  });
  await check(plan[6], async () => {
    for (const [id, topic, word] of [['20261126T123621.058829Z', 'baseline', 'fork'], ['20261203T120213.644315Z', 'thp', 'madvise']]) {
      await open('/?verification=1#run=example--' + id + '&topic=' + topic + '&case=0&step=2');
      const panel = page.locator('.code-trace-panel');
      await panel.locator('summary').click();
      assert((await panel.innerText()).includes(word));
      assert.equal(await page.locator('#export').isVisible(), true);
    }
    return {screenshot: await screenshot('05-thp-source')};
  });
  await check(plan[7], async () => {
    await page.goto(base + '/lesson?verification=1&run=' + demandId + '&case=demand512-1&phase=write_quarter');
    const picker = page.locator('#lesson-phase');
    await picker.waitFor();
    assert.equal(await picker.inputValue(), 'write_quarter');
    await picker.press('Home');
    for (let i = 0; i < 5; i++) await picker.press('ArrowDown');
    assert.equal(await picker.inputValue(), 'write_all');
    await page.locator('#prediction').fill(marker + ' Agent prediction');
    await page.locator('#result-notes').fill(marker + ' Agent historical replay verification, not a learner trial.');
    await page.locator('#explanation').fill('Verify the evidence binding; do not grade this UI check.');
    await page.locator('#save-record').click();
    await page.locator('#record-status').filter({hasText: '已保存第 1 条'}).waitFor();
    await page.reload();
    await picker.waitFor();
    assert.equal(await picker.inputValue(), 'write_all');
    assert((await page.locator('#result-notes').inputValue()).includes(marker));
    const bytes = await download('vmobserve-learning-notes', 'worksheet-basic.json',
      () => page.locator('#export-notes').click(), data => data.toString().includes(marker));
    const notes = JSON.parse(bytes);
    const report = await (await page.request.get(base + '/api/report?id=' + demandId)).json();
    assert.equal(notes.answer_origin, 'ui_verification');
    assert.equal(notes.assessment, 'not_graded');
    assert.equal(notes.records.length, 1);
    assert.deepEqual(notes.draft_selected_evidence, notes.records[0].evidence);
    assert.equal(notes.draft_selected_evidence.report_sha256, report.original_report_sha256);
    assert.deepEqual(notes.draft_selected_evidence.source_sha256, report.sources);
    assert.equal(notes.draft_selected_evidence.phase, 'write_all');
    const visitPage = async index => {
      await page.goto(base + '/lesson?verification=1&run=' + demandId + '&case=demand512-1&phase=write_quarter&page=' + index);
      await page.locator('#worksheet-page').filter({hasText:'#' + index + '（'}).waitFor();
      return page.locator('#prediction');
    };
    await (await visitPage(1)).fill(marker + ' page 1');
    const otherPage = await visitPage(32768);
    assert.equal(await otherPage.inputValue(), '');
    await otherPage.fill(marker + ' page 32768');
    assert.equal(await (await visitPage(1)).inputValue(), marker + ' page 1');
    assert.equal(await (await visitPage(32768)).inputValue(), marker + ' page 32768');
    await page.locator('#worksheet-library > summary').click();
    await page.locator('#worksheet-draft-entries li').filter({hasText:marker + ' Agent prediction'}).locator('button').click();
    await page.waitForURL(url => !url.searchParams.has('page'));
    await picker.waitFor();
    assert.equal(await page.locator('#prediction').inputValue(), marker + ' Agent prediction');
    assert.equal(await page.locator('#worksheet-page').isVisible(), false);
    return {bindings: 2, separate_page_drafts: true, screenshot: await screenshot('06-worksheet-exported')};
  });
  await check(plan[8], async () => {
    const id = args['student-record'] || 'example--20261120T113225.827429Z';
    let caseId = 'demand512-thp-off-2', caseIndex = 3, repeat = 2;
    const topic = args['student-record'] ? 'course' : 'group3';
    if (args['student-record']) {
      const measured = await (await page.request.get(base + '/api/report?id=' + encodeURIComponent(id))).json();
      assert.equal(measured.student_contract.status, 'passed');
      const cases = measured.cases.filter(c => c.suite === 'course')
        .sort((a,b) => b.parameters.requested_kib - a.parameters.requested_kib || a.parameters.repeat - b.parameters.repeat);
      caseIndex = cases.findIndex(c => c.parameters.repeat === 2 && c.parameters.requested_kib === 1);
      if (caseIndex < 0) caseIndex = cases.findIndex(c => c.parameters.requested_kib === 1);
      assert(caseIndex >= 0, 'supplied student record needs a 1 KiB case');
      caseId = cases[caseIndex].id;
      repeat = cases[caseIndex].parameters.repeat;
      await page.goto(base + '/lesson?verification=1&run=' + encodeURIComponent(id));
      const row = page.locator('#student-result a[aria-label="引用 1 KiB 第 ' + repeat + ' 轮"]');
      await row.waitFor();
      const editor = page.locator('[data-code]');
      const savedCode = await editor.inputValue();
      await editor.fill('');
      await page.locator('[data-run-code]').click();
      await page.locator('[data-code-status]').filter({hasText: '请先填写 course_touch'}).waitFor();
      assert.equal(await page.locator('#student-run').inputValue(), '');
      assert.equal(await page.locator('#student-result').innerText(), '');
      await editor.fill(savedCode);
      await page.locator('#student-run').selectOption(id);
      await row.click();
      const stage = page.locator('#lesson-phase');
      await stage.waitFor();
      await stage.press('Home');
      for (let i = 0; i < 4; i++) await stage.press('ArrowDown');
      assert.equal(await stage.inputValue(), 'write_half');
      await page.locator('#worksheet-back').click();
    } else {
      await open('/?verification=1#run=' + id + '&topic=group3&case=0&step=3');
      const rounds = page.locator('#case-select');
      await rounds.waitFor();
      await rounds.press('Home');
      for (let i = 0; i < 3; i++) await rounds.press('ArrowDown');
      assert.equal(await rounds.inputValue(), '3');
    }
    const cite = page.locator(topic === 'course' ? '#sequence-result a[href^="/lesson?"]' : '.lesson-note-action a').first();
    await cite.waitFor();
    const citation = new URL(await cite.getAttribute('href'), base);
    assert.equal(citation.searchParams.get('case'), caseId);
    assert.equal(citation.searchParams.get('phase'), 'write_half');
    assert.equal(citation.searchParams.get('verification'), '1');
    await cite.click();
    const picker = page.locator('#lesson-phase');
    await picker.waitFor();
    assert.equal(await picker.inputValue(), 'write_half');
    const prediction = marker + ' round ' + repeat + ' phase write_half';
    await page.locator('#prediction').fill(prediction);
    await page.locator('#result-notes').fill('Agent checks a measured repeat, not a learner trial.');
    await page.locator('#explanation').fill('Keep the selected case, stage and original hashes.');
    await page.locator('#save-record').click();
    await page.locator('#record-status').filter({hasText: '已保存第 2 条'}).waitFor();
    await page.reload();
    await picker.waitFor();
    assert.equal(await picker.inputValue(), 'write_half');
    assert.equal(await page.locator('#prediction').inputValue(), prediction);
    const replay = new URL(await page.locator('#worksheet-back').getAttribute('href'), base);
    const position = new URLSearchParams(replay.hash.slice(1));
    assert.equal(position.get('run'), id);
    assert.equal(position.get('case'), String(caseIndex));
    assert.equal(position.get('step'), '3');
    await page.locator('#worksheet-back').click();
    await page.locator('#sequence-result').waitFor();
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('case'), String(caseIndex));
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('step'), '3');
    await cite.click();
    await picker.waitFor();
    assert.equal(await page.locator('#prediction').inputValue(), prediction);
    const initial = await download('vmobserve-learning-notes', 'worksheet-before-import.json',
      () => page.locator('#export-notes').click(), bytes => bytes.toString().includes(prediction));
    const original = JSON.parse(initial);
    assert.equal(original.draft_selected_evidence.repeat, repeat);
    assert.equal(original.draft_selected_evidence.case_id, caseId);
    assert.equal(original.draft_selected_evidence.phase, 'write_half');

    // Test setup clears only this run's isolated UI-test worksheet storage.
    await page.evaluate(() => localStorage.removeItem('vmobserve-demand-worksheet-v1-ui-test'));
    await page.goto(base + '/lesson?verification=1&run=' + demandId + '&case=demand512-1');
    await picker.waitFor();
    assert.equal(await page.locator('#prediction').inputValue(), '');
    const importFile = async () => {
      const chooser = page.waitForEvent('filechooser');
      await page.locator('#import-notes').click();
      await (await chooser).setFiles(join(output, 'downloads/worksheet-before-import.json'));
      await page.locator('#import-status').filter({hasText: '导入完成'}).waitFor();
    };
    await importFile();
    // Importing another case must not put its answers into the case currently on screen.
    assert.equal(await page.locator('#prediction').inputValue(), '');
    assert((await page.locator('#import-status').innerText()).includes('新增 2 条'));
    await page.locator('#open-imported').click();
    await page.waitForURL(url => url.searchParams.get('run') === id && url.searchParams.get('case') === caseId);
    await picker.waitFor();
    assert.equal(await picker.inputValue(), 'write_half');
    assert.equal(await page.locator('#prediction').inputValue(), prediction);
    await page.reload();
    await picker.waitFor();
    assert.equal(await page.locator('#prediction').inputValue(), prediction);

    const local = prediction + ' local unsaved edit';
    await page.locator('#prediction').fill(local);
    await importFile();
    assert((await page.locator('#import-status').innerText()).includes('跳过 2 条重复回答'));
    assert.equal(await page.locator('#prediction').inputValue(), local);
    await page.locator('#worksheet-library > summary').click();
    await page.locator('[data-worksheet-restore="1"]').click();
    assert.equal(await page.locator('#prediction').inputValue(), prediction);
    await page.locator('#undo-worksheet-restore').click();
    assert.equal(await page.locator('#prediction').inputValue(), local);
    await page.reload();
    await picker.waitFor();
    assert.equal(await picker.inputValue(), 'write_half');
    assert.equal(await page.locator('#prediction').inputValue(), local);
    const exported = await download('vmobserve-learning-notes', 'vmobserve-learning-notes.json',
      () => page.locator('#export-notes').click(), bytes => bytes.toString().includes(local));
    const notes = JSON.parse(exported);
    assert.equal(notes.records.length, 2);
    assert.deepEqual(notes.records, original.records);
    assert.deepEqual(notes.draft_selected_evidence, original.draft_selected_evidence);
    assert.equal(notes.draft_selected_evidence.repeat, repeat);
    assert.equal(notes.draft_selected_evidence.phase, 'write_half');
    await page.setViewportSize({width: 390, height: 844});
    await page.locator('#import-notes').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('#import-notes').isVisible(), true);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    return {record_id: id, case_id: caseId, repeat, phase: 'write_half', source: topic, bindings: 3,
      import_preserved_other_case: true, duplicate_import_preserved_local_draft: true,
      original_records_unchanged: true, screenshot: await screenshot('07-worksheet-import-restored')};
  });
  await check(plan[9], async () => {
    await page.setViewportSize({width:1280,height:900});
    let token = 'before-restart';
    let task = {id:'synthetic-browser-job',mode:'sequence',target:'local',status:'running'};
    const requests = [];
    await page.route('**/api/config', route => route.fulfill({json:{token,executor:'local',host_system:'Linux'}}));
    await page.route('**/api/job', route => route.fulfill({json:task}));
    for (const action of ['cancel','recover']) await page.route('**/api/job/'+action, async route => {
      const request = route.request();
      assert.equal(request.headers()['x-vmobserve-token'], token);
      assert.deepEqual(request.postDataJSON(), {id:'synthetic-browser-job'});
      requests.push(action);
      await route.fulfill({status:202,json:{...task,status:action==='cancel'?'cancelling':'recovering'}});
      task = {...task,status:action==='cancel'?'cancelled':'interrupted',cleanup:{status:'confirmed'}};
    });
    try {
      await open(demandPath);
      await page.locator('#cancel-job').waitFor();
      token = 'after-restart'; // A fresh action must obtain the current service token.
      await page.locator('#cancel-job').click();
      await page.locator('#job').filter({hasText:'已中断'}).waitFor();
      assert.equal(await page.locator('#run').isEnabled(),true);
      task={...task,status:'cleanup_pending',cleanup:{status:'pending'}};
      await page.reload();
      await page.locator('#recover-job').waitFor();
      assert.equal(await page.locator('#run').isDisabled(),true);
      await page.locator('#recover-job').click();
      await page.locator('#job').filter({hasText:'意外中断'}).waitFor();
      assert.equal(await page.locator('#run').isEnabled(),true);
      assert.deepEqual(requests,['cancel','recover']);
      return {synthetic_api:true,new_linux_sampling:false,requests,token_refreshed:true,
        screenshot:await screenshot('08-collection-recovered')};
    } finally {
      for (const path of ['config','job','job/cancel','job/recover']) await page.unroute('**/api/'+path);
    }
  });
  assert.deepEqual(result.page_errors, []);
  result.status = 'passed';
} catch (error) {
  result.status = error.blocked ? 'blocked' : 'failed';
  result.error = String(error.stack || error);
  if (page) {
    result.failure_url = page.url();
    try { result.failure_text = await page.locator('body').innerText({timeout: 1000}); } catch {}
    try { await page.screenshot({path: join(output, 'failure.png'), timeout: 2000}); } catch {}
  }
} finally {
  for (const name of plan) if (!result.checks.some(check => check.name === name))
    result.checks.push({name, status: 'not_run', reason: 'earlier failure or missing prerequisite'});
  if (browser) {
    try { const session = await browser.newBrowserCDPSession(); await session.send('Browser.close'); } catch {}
    try { await browser.close(); } catch {}
  } else if (child && child.exitCode === null) child.kill();
  result.finished_at = new Date().toISOString();
  await writeFile(join(output, 'RESULT.json'), JSON.stringify(result, null, 2) + '\n', {flag: 'wx'});
  console.log(JSON.stringify({status: result.status, checks: result.checks.map(({name, status}) => ({name, status})), error: result.error}));
  process.exitCode = result.status === 'passed' ? 0 : result.status === 'blocked' ? 2 : 1;
}
