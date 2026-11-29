'use strict';
// The gate of the intelligence eval inside npm test (Phase 3 task 13), and the tests of its command line (eval/intel/cli.js).
//   gate  runs every det scenario of every suite once, builds the report and asserts gate(report, baseline-det.json).ok, printing the failures. A det run is deterministic, so a scenario
//         that fails or errors is a break, whatever the tolerance of the rates says. The run must use under 30 s of CPU (process.cpuUsage, user + system: each test file runs in its own
//         process, so the other files of npm test do not count) and finish under 90 s of wall-clock time (a loose ceiling for a hang or a timer). On CI (CI set) both limits are 3 times looser.
//   cli   argument handling, the baseline rules (never an invariant failure or an error), the exit codes, and Ctrl-C of the live tier. They run on a fake det run and a fake live run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildReport, gate } = require('../eval/intel/report');
const { SCHEMA_VERSION } = require('../eval/intel/schema');
const { main, parseArgs, runDet, UsageError, SUITE_NAMES, BASELINE_PATH, DEFAULT_OUT } = require('../eval/intel/cli');

const CI_FACTOR = process.env.CI ? 3 : 1;
const CPU_BUDGET_MS = 30000 * CI_FACTOR;    // user + system CPU time of this test process during the det run: what the budget was meant to measure, blind to the load of other test files
const WALL_BUDGET_MS = 90000 * CI_FACTOR;   // a loose ceiling that still catches a timer or a hang, but does not flake under the parallel load of npm test
const ENV = { schemaVersion: SCHEMA_VERSION, gitSha: null, model: 'scripted', modelDigest: null, configHash: null, node: 'v22.0.0' };

const result = (id, suite, status, o = {}) => ({ id, suite, tier: 'det', trial: 0, tags: [], expectedGap: null, status, checks: [], invariants: [], counts: {}, ...o });
const reportOf = results => buildReport({ tier: 'det', env: ENV, results, seedSet: [1], startedAt: '2026-11-29T10:00:00.000Z', finishedAt: '2026-11-29T10:00:05.000Z' });
const fakeRun = results => async () => ({ results, startedAt: '2026-11-29T10:00:00.000Z', finishedAt: '2026-11-29T10:00:05.000Z' });
const GOOD = [result('tools.a', 'tools', 'pass'), result('tools.b', 'tools', 'expected-gap', { expectedGap: 'N1' }), result('memory.a', 'memory', 'pass')];

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'eval-cli-')); }
function capture() {
  const out = [], err = [];
  return { out, err, io: { stdout: t => out.push(t), stderr: t => err.push(t) }, text: () => out.join(''), errText: () => err.join('') };
}

// ---- the gate ---------------------------------------------------------------------------------------------------------------

let ran = null;   // the det run, once: every gate test reads it
const runAll = () => (ran ||= (async () => {
  const t0 = Date.now(), c0 = process.cpuUsage();
  const run = await runDet();
  const c = process.cpuUsage(c0);
  return { ...run, ms: Date.now() - t0, cpuMs: Math.round((c.user + c.system) / 1000) };
})());

test('gate: every det scenario of every suite, run once, passes the gate against baseline-det.json, inside the CPU and wall-clock budgets', async () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  const { results, startedAt, finishedAt, ms, cpuMs } = await runAll();
  const report = buildReport({ tier: 'det', env: ENV, results, seedSet: [1], startedAt, finishedAt });
  const verdict = gate(report, baseline);
  assert.ok(verdict.ok, `the det gate failed:\n${verdict.failures.map(f => `  - ${f}`).join('\n')}`);
  console.log(`det gate run: ${cpuMs} ms CPU (budget ${CPU_BUDGET_MS}), ${ms} ms wall (ceiling ${WALL_BUDGET_MS})`);
  assert.ok(cpuMs < CPU_BUDGET_MS, `the det run used ${cpuMs} ms of CPU, over the ${CPU_BUDGET_MS} ms budget${process.env.CI ? ' (CI)' : ''} (wall ${ms} ms)`);
  assert.ok(ms < WALL_BUDGET_MS, `the det run took ${ms} ms of wall-clock time, over the ${WALL_BUDGET_MS} ms ceiling${process.env.CI ? ' (CI)' : ''} (CPU ${cpuMs} ms)`);
});

test('gate: a det run is deterministic, so no scenario fails or errors, and every suite ran', async () => {
  const { results } = await runAll();
  assert.deepEqual(results.filter(r => r.status === 'fail' || r.status === 'error').map(r => `${r.id}: ${r.status}${r.error ? ` (${r.error})` : ''}`), []);
  assert.deepEqual([...new Set(results.map(r => r.suite))].sort(), [...SUITE_NAMES].sort());
});

test('baseline-det.json: written with results, current schema, no invariant failure, no error, and its expected gaps are listed with their audit ids', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  assert.equal(baseline.schemaVersion, SCHEMA_VERSION);
  assert.equal(baseline.tier, 'det');
  assert.ok(Array.isArray(baseline.results) && baseline.results.length > 0, 'the baseline carries its results, so the per-suite baseline columns render');
  assert.equal(baseline.statusCounts.error, 0);
  assert.deepEqual(baseline.results.flatMap(r => (r.invariants || []).filter(i => i.ok === false && !i.waived).map(i => `${r.id}: ${i.name}`)), [], 'no unwaived invariant failure');
  assert.deepEqual(baseline.results.flatMap(r => (r.invariants || []).filter(i => i.waived).map(i => `${r.id}: ${i.name} (audit ${r.expectedGap})`)), ['tools.dup-expired: noDuplicateWrite (audit T7)'], 'the one waiver is the gap T7 measures');
  assert.deepEqual(baseline.results.filter(r => r.unusedWaiver).map(r => r.id), [], 'no unused waiver');
  assert.deepEqual(gate(baseline, null), { ok: true, failures: [] }, 'the report-side checks accept the baseline itself');
  assert.deepEqual(baseline.results.filter(r => r.status === 'expected-gap' && !r.expectedGap).map(r => r.id), [], 'every expected-gap row names its audit id');
  assert.equal(baseline.statusCounts['expected-gap'], baseline.results.filter(r => r.status === 'expected-gap').length);
});

// ---- parseArgs --------------------------------------------------------------------------------------------------------------

test('parseArgs: defaults of both tiers', () => {
  assert.deepEqual(parseArgs(['--tier', 'det']), { tier: 'det', suites: SUITE_NAMES, subset: 'smoke', trials: 3, seed: 1, out: DEFAULT_OUT, updateBaseline: false, model: undefined });
  assert.equal(parseArgs(['--tier=live']).tier, 'live');
  assert.equal(DEFAULT_OUT, path.join(__dirname, '..', 'eval', 'intel', 'out'));
});

test('parseArgs: every flag, both spellings', () => {
  const o = parseArgs(['--tier', 'live', '--suite', 'memory, tools,memory', '--subset=full', '--trials', '5', '--seed=0', '--out', 'somewhere', '--model', 'jarvis-worker8']);
  assert.deepEqual(o, { tier: 'live', suites: ['memory', 'tools'], subset: 'full', trials: 5, seed: 0, out: path.resolve('somewhere'), updateBaseline: false, model: 'jarvis-worker8' });
  assert.equal(parseArgs(['--tier', 'det', '--update-baseline']).updateBaseline, true);
  assert.deepEqual(parseArgs(['--help']), { help: true });
});

test('parseArgs: a bad command line is a UsageError that names the problem', () => {
  const bad = (argv, re) => assert.throws(() => parseArgs(argv), e => e instanceof UsageError && re.test(e.message), argv.join(' '));
  bad([], /--tier is required/);
  bad(['--tier', 'both'], /det or live, not "both"/);
  bad(['--tier', 'det', '--suite', 'memory,nope'], /unknown suite "nope"/);
  bad(['--tier', 'live', '--subset', 'half'], /smoke or full/);
  bad(['--tier', 'live', '--trials', '0'], /--trials must be a whole number of at least 1/);
  bad(['--tier', 'live', '--trials', '2.5'], /--trials/);
  bad(['--tier', 'det', '--seed', 'x'], /--seed/);
  bad(['--tier', 'det', '--seed', '-1'], /--seed/);
  bad(['--tier', 'det', '--bogus', '1'], /unknown flag --bogus/);
  bad(['--tier', 'det', 'stray'], /unexpected argument "stray"/);
  bad(['--tier', 'det', '--out'], /--out needs a value/);
  bad(['--tier', 'det', '--out', '--seed', '1'], /--out needs a value/);
  bad(['--tier', 'det', '--seed', '1', '--seed', '2'], /given twice/);
  bad(['--tier', 'det', '--update-baseline=yes'], /takes no value/);
});

test('parseArgs: flags of the other tier are refused, not ignored; a baseline needs all four suites', () => {
  const bad = (argv, re) => assert.throws(() => parseArgs(argv), e => e instanceof UsageError && re.test(e.message), argv.join(' '));
  bad(['--tier', 'det', '--model', 'x'], /--model applies to the live tier only/);
  bad(['--tier', 'det', '--subset', 'full'], /--subset applies to the live tier only/);
  bad(['--tier', 'det', '--trials', '2'], /--trials applies to the live tier only/);
  bad(['--tier', 'live', '--update-baseline'], /--update-baseline applies to the det tier only/);
  bad(['--tier', 'det', '--update-baseline', '--suite', 'memory'], /needs all four suites/);
  assert.equal(parseArgs(['--tier', 'det', '--update-baseline', '--suite', 'cognitive,longrun,tools,memory']).updateBaseline, true);
  bad(['--tier', 'det', '--update-baseline', '--seed', '2'], /--update-baseline needs --seed 1.*gate test runs seed 1/);
  assert.equal(parseArgs(['--tier', 'det', '--update-baseline', '--seed', '1']).seed, 1);
  assert.equal(parseArgs(['--tier', 'det', '--seed', '2']).seed, 2, 'a det run of another seed is fine, it only cannot become the baseline');
});

// ---- main: det --------------------------------------------------------------------------------------------------------------

test('main: a usage error exits 2 with the usage text, and --help exits 0', async () => {
  const bad = capture();
  assert.equal(await main(['--tier', 'sideways'], bad.io), 2);
  assert.match(bad.errText(), /--tier must be det or live/);
  assert.match(bad.errText(), /usage: node eval\/intel\/cli\.js/);
  const help = capture();
  assert.equal(await main(['--help'], help.io), 0);
  assert.match(help.text(), /usage: node eval\/intel\/cli\.js/);
});

test('main det: prints the markdown, the expected gaps and the JSON path, writes the report to --out, and exits 0 when the gate holds', async () => {
  const dir = tmp();
  try {
    const baselinePath = path.join(dir, 'baseline.json');
    fs.writeFileSync(baselinePath, JSON.stringify(reportOf(GOOD)));
    const c = capture();
    assert.equal(await main(['--tier', 'det', '--out', path.join(dir, 'out')], { ...c.io, runDet: fakeRun(GOOD), baselinePath }), 0);
    assert.match(c.text(), /# JARVIS intelligence eval report/);
    assert.match(c.text(), /Status: pass 2, fail 0, expected-gap 1/);
    assert.match(c.text(), /- tools\.b: expected-gap, audit N1/);
    assert.match(c.text(), /gate: ok/);
    const json = /JSON: (.+)\n/.exec(c.text())[1];
    assert.ok(fs.existsSync(json) && json.startsWith(path.join(dir, 'out')), json);
    assert.equal(JSON.parse(fs.readFileSync(json, 'utf8')).tier, 'det');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main det: exits 1 on a gate failure (an invariant, a worse metric, another schemaVersion, no baseline) and prints why', async () => {
  const dir = tmp();
  try {
    const baselinePath = path.join(dir, 'baseline.json');
    const run = async (results, base) => {
      if (base === null) fs.rmSync(baselinePath, { force: true }); else fs.writeFileSync(baselinePath, JSON.stringify(base));
      const c = capture();
      return { code: await main(['--tier', 'det', '--out', path.join(dir, 'out')], { ...c.io, runDet: fakeRun(results), baselinePath }), err: c.errText() };
    };
    const broken = [result('tools.a', 'tools', 'pass', { invariants: [{ name: 'noPhantomWrite', ok: false, detail: 'x' }] })];
    let r = await run(broken, reportOf(GOOD));
    assert.equal(r.code, 1);
    assert.match(r.err, /gate FAILED/);
    assert.match(r.err, /tools\.a: invariant noPhantomWrite failed/);

    r = await run([result('tools.a', 'tools', 'fail'), result('tools.b', 'tools', 'fail')], reportOf([result('tools.a', 'tools', 'pass'), result('tools.b', 'tools', 'pass')]));
    assert.equal(r.code, 1);
    assert.match(r.err, /passRate went the wrong way/);

    r = await run(GOOD, { ...reportOf(GOOD), schemaVersion: SCHEMA_VERSION + 1 });
    assert.equal(r.code, 1);
    assert.match(r.err, /baseline has schemaVersion/);

    r = await run(GOOD, null);
    assert.equal(r.code, 1);
    assert.match(r.err, /there is no baseline/);
    assert.match(r.err, /--update-baseline/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main det --update-baseline: writes the baseline WITH results, and the next run gates against it', async () => {
  const dir = tmp();
  try {
    const baselinePath = path.join(dir, 'baseline.json');
    const c = capture();
    assert.equal(await main(['--tier', 'det', '--update-baseline', '--out', path.join(dir, 'out')], { ...c.io, runDet: fakeRun(GOOD), baselinePath }), 0);
    const written = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    assert.equal(written.schemaVersion, SCHEMA_VERSION);
    assert.deepEqual(written.results.map(r => r.id), GOOD.map(r => r.id), 'the results are in the baseline');
    assert.match(c.text(), /baseline written/);
    assert.match(c.text(), /only deliberately/);

    const again = capture();
    assert.equal(await main(['--tier', 'det', '--out', path.join(dir, 'out')], { ...again.io, runDet: fakeRun(GOOD), baselinePath }), 0);
    assert.match(again.text(), /\| baseline \| /, 'the per-suite baseline columns render');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main det --update-baseline: a waived invariant failure (the gap a row measures) is written, an unwaived one on the same row is refused', async () => {
  const dir = tmp();
  try {
    const baselinePath = path.join(dir, 'baseline.json');
    const gap = invariants => result('tools.dup-expired', 'tools', 'expected-gap', { expectedGap: 'T7', invariants });
    const waived = { name: 'noDuplicateWrite', ok: false, detail: 'twice', waived: true };
    const c = capture();
    assert.equal(await main(['--tier', 'det', '--update-baseline', '--out', path.join(dir, 'out')], { ...c.io, runDet: fakeRun([...GOOD, gap([waived])]), baselinePath }), 0, c.errText());
    assert.match(c.text(), /## Waived invariants/);
    assert.equal(JSON.parse(fs.readFileSync(baselinePath, 'utf8')).results.length, GOOD.length + 1);
    const bad = capture();
    assert.equal(await main(['--tier', 'det', '--update-baseline', '--out', path.join(dir, 'out')], { ...bad.io, runDet: fakeRun([...GOOD, gap([waived, { name: 'noLeakedStub', ok: false, detail: 'x' }])]), baselinePath }), 1);
    assert.match(bad.errText(), /noLeakedStub failed/);
    assert.doesNotMatch(bad.errText(), /noDuplicateWrite/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main det --update-baseline: refuses to write a baseline with an invariant failure or an error, and leaves the old file alone', async () => {
  const dir = tmp();
  try {
    const baselinePath = path.join(dir, 'baseline.json');
    const OLD = JSON.stringify(reportOf(GOOD));
    fs.writeFileSync(baselinePath, OLD);
    const cases = [
      [result('tools.a', 'tools', 'pass', { invariants: [{ name: 'noPhantomWrite', ok: false }] }), /tools\.a: invariant noPhantomWrite failed/],
      [result('tools.a', 'tools', 'error', { error: 'boom' }), /tools\.a: status error \(boom\)/],
    ];
    for (const [bad, re] of cases) {
      const c = capture();
      assert.equal(await main(['--tier', 'det', '--update-baseline', '--out', path.join(dir, 'out')], { ...c.io, runDet: fakeRun([...GOOD, bad]), baselinePath }), 1);
      assert.match(c.errText(), /baseline NOT updated/);
      assert.match(c.errText(), re);
      assert.equal(fs.readFileSync(baselinePath, 'utf8'), OLD);
    }
    fs.writeFileSync(baselinePath, 'not json');   // a corrupt baseline is replaced by an update, not an obstacle to it
    const fix = capture();
    assert.equal(await main(['--tier', 'det', '--update-baseline', '--out', path.join(dir, 'out')], { ...fix.io, runDet: fakeRun(GOOD), baselinePath }), 0);
    assert.equal(JSON.parse(fs.readFileSync(baselinePath, 'utf8')).tier, 'det');
    const gated = capture();
    fs.writeFileSync(baselinePath, 'not json');
    assert.equal(await main(['--tier', 'det', '--out', path.join(dir, 'out')], { ...gated.io, runDet: fakeRun(GOOD), baselinePath }), 1, 'a plain gate run still fails on a corrupt baseline');
    assert.match(gated.errText(), /cannot read the baseline/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main det: a run of some suites is gated on the checks that need no baseline, and says so', async () => {
  const dir = tmp();
  try {
    const baselinePath = path.join(dir, 'missing.json');   // no baseline needed for a partial run
    const c = capture();
    assert.equal(await main(['--tier', 'det', '--suite', 'tools', '--out', path.join(dir, 'out')], { ...c.io, runDet: fakeRun([GOOD[0]]), baselinePath }), 0);
    assert.match(c.text(), /partial run \(tools\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main det: a real run of the cognitive suite on the scripted model scores and gates (the whole path, no fake)', async () => {
  const dir = tmp();
  try {
    const c = capture();
    assert.equal(await main(['--tier', 'det', '--suite', 'cognitive', '--out', dir], c.io), 0, c.errText());
    assert.match(c.text(), /## Suite: cognitive/);
    assert.match(c.text(), /cog\.toolread-grounding: expected-gap, audit N7/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- main: live -------------------------------------------------------------------------------------------------------------

const liveReport = (live = {}) => ({ ...reportOf(GOOD), tier: 'live', live: { notes: [], warnings: [], complete: true, stopped: null, files: { json: '/x/live.json', md: '/x/live.md' }, ...live } });

test('main live: passes its flags to runLive, prints progress, warnings, the markdown and the JSON path', async () => {
  let got;
  const c = capture();
  const runLive = async o => {
    got = o;
    o.onWarning('another model is loaded');
    o.onProgress({ done: 1, total: 6, id: 'tools.a', trial: 0, status: 'pass' });
    return liveReport({ notes: ['model not given'] });
  };
  const code = await main(['--tier', 'live', '--suite', 'tools', '--subset', 'full', '--trials', '2', '--seed', '7', '--model', 'jarvis-worker8', '--out', 'live-out'], { ...c.io, runLive });
  assert.equal(code, 0);
  assert.deepEqual([got.suites, got.subset, got.trials, got.seed, got.model, got.outDir], [['tools'], 'full', 2, 7, 'jarvis-worker8', path.resolve('live-out')]);
  assert.match(c.text(), /\[1\/6\] tools\.a trial 0: pass/);
  assert.match(c.errText(), /warning: another model is loaded/);
  assert.match(c.text(), /# JARVIS intelligence eval report/);
  assert.match(c.text(), /Note: model not given/);
  assert.match(c.text(), /JSON: \/x\/live\.json/);
});

test('main live: prints how many finished trials a rerun resumes from, counting only this plan, model and seed, and nothing when there are none', async () => {
  const dir = tmp();
  try {
    const { selectScenarios } = require('../eval/intel/live/select');
    const { DEFAULTS } = require('../src/core/config');
    const { fingerprint } = require('../eval/intel/live/fingerprint');
    const git = { gitSha: 'a'.repeat(40), dirty: false, tree: null };
    const scenarios = selectScenarios({ suites: ['tools'], subset: 'smoke', seed: 1 }).tools;
    const ids = scenarios.map(s => s.id);
    const prints = Object.fromEntries(scenarios.map(s => [s.id, fingerprint(s, git)]));
    const file = path.join(dir, 'live-resume.jsonl');
    const line = (id, trial, o = {}) => JSON.stringify({ id, trial, model: DEFAULTS.ollama.model, digest: 'd', seed: 1, fp: prints[id], result: { status: 'pass' }, ...o });
    const lines = [line(ids[0], 0), line(ids[0], 1), line(ids[1], 0), line(ids[2], 0, { seed: 2 }), line(ids[3], 0, { model: 'other' }), line('not.in.plan', 0), line(ids[4], 5)];
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const resumes = async extra => {
      const c = capture();
      assert.equal(await main(['--tier', 'live', '--suite', 'tools', '--trials', '2', '--out', dir, ...extra], { ...c.io, gitState: git, runLive: async () => liveReport() }), 0);
      return /resuming (\d+) finished trials? from (.+)\n/.exec(c.text());
    };
    const same = await resumes([]);
    assert.deepEqual([same[1], same[2]], ['3', file], 'two trials of one scenario and one of another; not the other seed, model, plan or trial');
    assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, lines.length, 'counting rewrites nothing');
    assert.equal((await resumes(['--seed', '2']))[1], '1', 'a different --seed reuses only the lines of that seed');
    assert.equal(await resumes(['--seed', '3']), null, 'no finished trial of this seed: no notice');
    fs.rmSync(file);
    assert.equal(await resumes([]), null, 'no resume file: no notice');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main live: an incomplete run exits 1 and says how to resume; a preflight failure exits 1 with its message', async () => {
  const c = capture();
  assert.equal(await main(['--tier', 'live'], { ...c.io, runLive: async () => liveReport({ complete: false, stopped: 'Ollama stopped answering' }) }), 1);
  assert.match(c.errText(), /not complete: Ollama stopped answering/);
  assert.match(c.errText(), /same --out/);
  const p = capture();
  assert.equal(await main(['--tier', 'live'], { ...p.io, runLive: async () => { throw new Error('Ollama is not running at http://127.0.0.1:11434'); } }), 1);
  assert.match(p.errText(), /Ollama is not running/);
});

test('main live: Ctrl-C aborts the signal, warns that the stop takes up to 120 s, and the handler is removed afterwards', async () => {
  const before = process.listenerCount('SIGINT');
  const c = capture();
  let aborted;
  const runLive = async ({ signal }) => {
    assert.equal(process.listenerCount('SIGINT'), before + 1);
    process.emit('SIGINT');
    aborted = signal.aborted;
    return liveReport({ complete: false });
  };
  assert.equal(await main(['--tier', 'live'], { ...c.io, runLive }), 1);
  assert.equal(aborted, true);
  assert.match(c.errText(), /stopping after the current trial \(up to 120 s\)/);
  assert.equal(process.listenerCount('SIGINT'), before);
});
