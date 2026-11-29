'use strict';
// Tests for the cause summary (F2): eval/intel/summary.js and the `summary` subcommand. Only counts are read and printed; the fixtures are small report objects, no chat of any kind.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { summarize, toSummaryMarkdown } = require('../eval/intel/summary');
const { CAUSES } = require('../eval/intel/diagnose/causes');
const { main, parseSummary } = require('../eval/intel/cli');

const withTmp = async fn => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-summary-')); try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

const diagnose = { byCause: { 'not-called': { count: 4, share: 0.5, lean: 'model' }, invented: { count: 1, share: 0.125, lean: 'model' }, 'not-offered': { count: 3, share: 0.375, lean: 'pipeline' } } };
const offline = { byCause: { invented: 5, 'tool-error': 2, infra: 0, other: 1 } };
const rerun = { byCause: { invented: 6, other: 3 }, byCauseTurns: { invented: 2, other: 1 } };   // trials (byCause) are never what the summary reads
const lean = id => CAUSES.find(c => c.id === id).lean;

test('(g) three small fixtures merge per cause and sort by synthetic + real, largest first', () => {
  const s = summarize({ diagnose, offline, rerun });
  assert.deepEqual(s.rows, [
    { cause: 'invented', lean: lean('invented'), synthetic: 1, real: 5, realStill: 2 },          // 6
    { cause: 'not-called', lean: lean('not-called'), synthetic: 4, real: 0, realStill: 0 },      // 4
    { cause: 'not-offered', lean: lean('not-offered'), synthetic: 3, real: 0, realStill: 0 },    // 3
    { cause: 'tool-error', lean: lean('tool-error'), synthetic: 0, real: 2, realStill: 0 },      // 2
    { cause: 'other', lean: lean('other'), synthetic: 0, real: 1, realStill: 1 },                // 1
  ]);
  assert.deepEqual(s.inputs, { diagnose: true, offline: true, rerun: true });
});

test('a tie goes to the earlier cause of the taxonomy; a cause with no count anywhere has no row; a count that is only still-failing keeps its row', () => {
  const s = summarize({ diagnose: { byCause: { invented: { count: 2 }, 'not-delivered': { count: 2 } } }, offline: { byCause: { infra: 0 } }, rerun: { byCause: { 'wrong-state': 3 }, byCauseTurns: { 'wrong-state': 1 } } });
  assert.deepEqual(s.rows.map(r => r.cause), ['not-delivered', 'invented', 'wrong-state']);
  assert.equal(s.rows[2].realStill, 1);
});

test('a report that is not given counts 0 and is named; garbage counts are ignored', () => {
  const s = summarize({ offline: { byCause: { invented: 3, other: 'x', infra: -2 } } });
  assert.deepEqual(s.rows, [{ cause: 'invented', lean: lean('invented'), synthetic: 0, real: 3, realStill: 0 }]);
  assert.deepEqual(s.inputs, { diagnose: false, offline: true, rerun: false });
  const md = toSummaryMarkdown(s);
  assert.match(md, /Not given: diagnose, rerun/);
  assert.match(md, /\| invented \| model \| 0 \| 3 \| 0 \|/);
  assert.deepEqual(summarize({}).rows, []);
  assert.match(toSummaryMarkdown(summarize()), /No cause has a count/);
});

test('the markdown has one table row per cause, in the sorted order', () => {
  const md = toSummaryMarkdown(summarize({ diagnose, offline, rerun }));
  const rows = md.split('\n').filter(l => /^\| [a-z-]+ \| (pipeline|model|mixed) \|/.test(l));
  assert.deepEqual(rows.map(l => l.split('|')[1].trim()), ['invented', 'not-called', 'not-offered', 'tool-error', 'other']);
  assert.match(md, /\| invented \| model \| 1 \| 5 \| 2 \|/);
});

// ---- the subcommand ---------------------------------------------------------------------------------------------------------------

const cli = async (argv, over = {}) => {
  const out = [], err = [];
  const code = await main(argv, { stdout: t => out.push(t), stderr: t => err.push(t), ...over });
  return { code, stdout: out.join(''), stderr: err.join('') };
};
const put = (file, body, mtimeSec) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(body)); fs.utimesSync(file, mtimeSec, mtimeSec); };

test('summary: with no flags it reads the newest file of each kind under the out dir', () => withTmp(async dir => {
  put(path.join(dir, 'diagnose', '2026-11-29T10-00-00-000Z-diagnose.json'), { byCause: { 'not-called': { count: 99 } } }, 1000);
  put(path.join(dir, 'diagnose', '2026-11-29T12-00-00-000Z-diagnose.json'), diagnose, 2000);
  put(path.join(dir, 'replay', 'offline.json'), offline, 2000);
  put(path.join(dir, 'replay', 'rerun.json'), rerun, 2000);
  put(path.join(dir, '2026-11-29T09-00-00-000Z-det.json'), { results: [] }, 3000);
  fs.writeFileSync(path.join(dir, 'replay', 'flagged.jsonl'), 'QUOKKA-CHAT-TEXT\n');
  const res = await cli(['summary'], { outDir: dir });
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /\| invented \| model \| 1 \| 5 \| 2 \|/);
  assert.match(res.stdout, /\| not-called \| model \| 4 \| 0 \| 0 \|/);
  assert.ok(!res.stdout.includes('99'), 'the older diagnose report was used');
  assert.ok(!res.stdout.includes('QUOKKA'));
}));

test('summary: explicit paths win; with no report anywhere it says so and exits 0', () => withTmp(async dir => {
  const only = path.join(dir, 'x', 'mine-offline.json');
  put(only, offline, 1000);
  put(path.join(dir, 'replay', 'offline.json'), { byCause: { other: 50 } }, 5000);
  const res = await cli(['summary', '--offline', only], { outDir: dir });
  assert.equal(res.code, 0);
  assert.match(res.stdout, /\| invented \| model \| 0 \| 5 \| 0 \|/);
  assert.ok(!res.stdout.includes('50'));
  const empty = await cli(['summary'], { outDir: path.join(dir, 'nothing-here') });
  assert.equal(empty.code, 0);
  assert.match(empty.stdout, /Not given: diagnose, offline, rerun/);
}));

test('summary: a file that is not JSON is exit 1, naming the path and none of its text', () => withTmp(async dir => {
  const bad = path.join(dir, 'offline.json');
  fs.writeFileSync(bad, '{ ZEBRA-SECRET-CHAT not json');
  const res = await cli(['summary', '--offline', bad], { outDir: dir });
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes(bad));
  assert.ok(!`${res.stdout}${res.stderr}`.includes('ZEBRA-SECRET'));
  const missing = await cli(['summary', '--rerun', path.join(dir, 'nope.json')], { outDir: dir });
  assert.equal(missing.code, 1);
}));

test('summary: flags are checked like the other subcommands', async () => {
  assert.deepEqual(parseSummary([]), { diagnose: undefined, offline: undefined, rerun: undefined });
  assert.equal(parseSummary(['--rerun', 'a.json']).rerun, path.resolve('a.json'));
  const bad = await cli(['summary', '--bogus']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /unknown flag --bogus/);
  const help = await cli(['summary', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /usage: node eval\/intel\/cli\.js summary/);
});

test('I4: realStill counts turns (byCauseTurns), not trials: one turn that fails in 3 trials is 1, and a report with only trial counts adds nothing', () => {
  const s = summarize({ rerun: { byCause: { invented: 3 }, byCauseTurns: { invented: 1 } } });
  assert.deepEqual(s.rows, [{ cause: 'invented', lean: lean('invented'), synthetic: 0, real: 0, realStill: 1 }]);
  assert.deepEqual(summarize({ rerun: { byCause: { invented: 3 } } }).rows, []);
  assert.match(toSummaryMarkdown(s), /real, still failing \(any trial\)/);
});

test('I1: det-sourced scenarios (byCauseDet) add to synthetic, are named as pipeline faults, and do not change the lean of the cause', () => {
  const s = summarize({ diagnose: { byCause: { 'not-called': { count: 2, lean: 'model' } }, byCauseDet: { 'not-called': { count: 1, lean: 'pipeline' }, 'not-offered': { count: 1, lean: 'pipeline' } } } });
  assert.deepEqual(s.rows, [
    { cause: 'not-called', lean: lean('not-called'), synthetic: 3, syntheticDet: 1, real: 0, realStill: 0 },
    { cause: 'not-offered', lean: lean('not-offered'), synthetic: 1, syntheticDet: 1, real: 0, realStill: 0 },
  ]);
  const md = toSummaryMarkdown(s);
  assert.match(md, /\| not-called \| model \| 3 \(1 via det: pipeline\) \| 0 \| 0 \|/);
  assert.equal(summarize({ diagnose }).rows.some(r => 'syntheticDet' in r), false, 'no det scenario, no syntheticDet key');
});
