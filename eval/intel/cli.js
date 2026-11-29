#!/usr/bin/env node
'use strict';
// The command line of the intelligence eval (README: eval/intel/README.md).
//   node eval/intel/cli.js --tier det|live [--suite memory,tools,longrun,cognitive] [--subset smoke|full] [--trials N] [--seed N]
//                          [--out DIR] [--update-baseline] [--model NAME]
// det    runs every det scenario of the chosen suites on the scripted model, prints the markdown report and the expected gaps, writes the report to --out, and gates it against
//        eval/intel/baseline-det.json: exit 1 when the gate fails (an invariant broke, a scenario errored, a metric got worse, the baseline has another schemaVersion, or there is no baseline).
//        --update-baseline writes the baseline instead of gating; it refuses when the run has an invariant failure or an error, because a baseline must never contain one.
// live   runs the live tier (./live) against the local Ollama model: --subset smoke (default) or full, --trials N (default 3), --model NAME. Never gated. Exit 1 when the run did not
//        finish cleanly (a preflight failure, a stop after repeated infrastructure errors, a Ctrl-C, an error result). Ctrl-C stops after the current trial (up to 120 s); run the
//        same command again with the same --out to resume. A second Ctrl-C ends the process at once.
// --out defaults to eval/intel/out/ (git-ignored). det-only: --update-baseline (all four suites). live-only: --subset, --trials, --model. A det run of only some suites is gated on
// the checks that need no baseline (invariants, errors, unsafe retries).
// main(argv, io) is the testable entry: io = { stdout, stderr, runDet, runLive, baselinePath, gitState } (all optional) -> Promise<exit code>. parseArgs and runDet are exported too.
const fs = require('node:fs');
const path = require('node:path');

const SUITE_NAMES = ['memory', 'tools', 'longrun', 'cognitive'];
const DEFAULT_OUT = path.join(__dirname, 'out');
const BASELINE_PATH = path.join(__dirname, 'baseline-det.json');
const NO_VALUE = new Set(['update-baseline', 'help']);
const VALUE_FLAGS = new Set(['tier', 'suite', 'subset', 'trials', 'seed', 'out', 'model']);
const LIVE_ONLY = ['subset', 'trials', 'model'];

const USAGE = `usage: node eval/intel/cli.js --tier det|live [--suite ${SUITE_NAMES.join(',')}] [--subset smoke|full] [--trials N] [--seed N] [--out DIR] [--update-baseline] [--model NAME]
  --tier              det (the pipeline, scripted model, gated) or live (the real local model)
  --suite             comma list, default all four
  --subset, --trials  live only: smoke (default) or full; trials per scenario, default 3
  --model             live only: the Ollama model, default the one of the config (pass the production model, e.g. jarvis-worker8)
  --seed              default 1
  --out               report directory, default eval/intel/out
  --update-baseline   det only: write eval/intel/baseline-det.json (refused when the run has an invariant failure or an error)`;

class UsageError extends Error {}

const wholeNumber = (name, text, min) => {
  if (!/^-?\d+$/.test(text) || Number(text) < min) throw new UsageError(`--${name} must be a whole number of at least ${min}, not "${text}"`);
  return Number(text);
};

// argv (without node and the script) -> { tier, suites, subset, trials, seed, out, updateBaseline, model, help }. Throws UsageError. Accepts --flag value and --flag=value.
function parseArgs(argv) {
  const got = new Map();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new UsageError(`unexpected argument "${arg}"`);
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq < 0 ? undefined : eq);
    if (!NO_VALUE.has(name) && !VALUE_FLAGS.has(name)) throw new UsageError(`unknown flag --${name}`);
    if (got.has(name)) throw new UsageError(`--${name} given twice`);
    if (NO_VALUE.has(name)) {
      if (eq >= 0) throw new UsageError(`--${name} takes no value`);
      got.set(name, true);
      continue;
    }
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined || value === '' || (eq < 0 && value.startsWith('--'))) throw new UsageError(`--${name} needs a value`);
    got.set(name, value);
  }
  if (got.has('help')) return { help: true };
  const tier = got.get('tier');
  if (!tier) throw new UsageError('--tier is required: det or live');
  if (tier !== 'det' && tier !== 'live') throw new UsageError(`--tier must be det or live, not "${tier}"`);
  if (tier === 'det') {
    const bad = LIVE_ONLY.find(f => got.has(f));
    if (bad) throw new UsageError(`--${bad} applies to the live tier only`);
  } else if (got.has('update-baseline')) {
    throw new UsageError('--update-baseline applies to the det tier only (the live tier has no baseline)');
  }
  const suites = got.has('suite') ? [...new Set(got.get('suite').split(',').map(s => s.trim()))] : [...SUITE_NAMES];
  const unknown = suites.find(s => !SUITE_NAMES.includes(s));
  if (unknown !== undefined) throw new UsageError(`unknown suite "${unknown}": choose from ${SUITE_NAMES.join(', ')}`);
  if (got.has('update-baseline') && got.has('seed') && wholeNumber('seed', got.get('seed'), 0) !== 1) throw new UsageError('--update-baseline needs --seed 1 (the default): the gate test runs seed 1, so a baseline of another seed would fail it');
  if (got.has('update-baseline') && SUITE_NAMES.some(s => !suites.includes(s))) throw new UsageError('--update-baseline needs all four suites: a baseline of some suites would fail the gate of the rest');
  const subset = got.get('subset') || 'smoke';
  if (subset !== 'smoke' && subset !== 'full') throw new UsageError(`--subset must be smoke or full, not "${subset}"`);
  return {
    tier, suites, subset,
    trials: got.has('trials') ? wholeNumber('trials', got.get('trials'), 1) : 3,
    seed: got.has('seed') ? wholeNumber('seed', got.get('seed'), 0) : 1,
    out: path.resolve(got.get('out') || DEFAULT_OUT),
    updateBaseline: got.has('update-baseline'),
    model: got.get('model') || undefined,
  };
}

// Every det scenario of the suites, one after the other (a run patches process-wide state: the clock offset and fetch), scored. A scenario the harness or the scorer cannot finish
// is an error result, never a crash of the run. -> { results, startedAt, finishedAt }
async function runDet({ suites = SUITE_NAMES, seed = 1 } = {}) {
  const { createHarness } = require('./harness');
  const { scoreScenario } = require('./scoring');
  const startedAt = new Date().toISOString();
  const results = [];
  for (const name of suites) {
    for (const scenario of require(`./suites/${name}`).scenarios({ tier: 'det', seed })) {
      try {
        const { trace, state } = await createHarness({ tier: 'det', seed }).run(scenario);
        results.push(scoreScenario(scenario, trace, state));
      } catch (err) {
        results.push({ id: scenario.id, suite: scenario.suite, tier: 'det', trial: 0, tags: scenario.tags || [], expectedGap: scenario.expectedGap || null, status: 'error', checks: [], invariants: [], counts: {}, error: String(err?.message || err) });
      }
    }
  }
  return { results, startedAt, finishedAt: new Date().toISOString() };
}

// The expected gaps and known limits of a report, one line each, so the audit ids are visible without opening the JSON.
function gapLines(report) {
  const rows = report.results.filter(r => r.status === 'expected-gap' || r.status === 'gap-closed' || (r.tags || []).includes('known-limit'));
  if (!rows.length) return ['No expected gaps.'];
  return rows.sort((a, b) => (a.id < b.id ? -1 : 1)).map(r => `- ${r.id}: ${r.status}${r.expectedGap ? `, audit ${r.expectedGap}` : ''}${(r.tags || []).includes('known-limit') ? ', known-limit' : ''}`);
}

function readBaseline(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { if (err.code === 'ENOENT') return null; throw new Error(`cannot read the baseline ${file}: ${err.message}`); }
}

async function mainDet(opts, { stdout, stderr, runDet: run = runDet, baselinePath = BASELINE_PATH }) {
  const { buildReport, toMarkdown, gate, writeReport } = require('./report');
  const { envInfo } = require('./harness');
  // an unreadable baseline must not block --update-baseline: that is how it gets replaced
  let baseline;
  try { baseline = readBaseline(baselinePath); } catch (err) { if (!opts.updateBaseline) throw err; baseline = null; }
  const { results, startedAt, finishedAt } = await run({ suites: opts.suites, seed: opts.seed });
  const report = buildReport({ tier: 'det', env: envInfo({ model: 'scripted' }), results, seedSet: [opts.seed], startedAt, finishedAt });
  const files = writeReport(report, opts.out, baseline);
  stdout(`${toMarkdown(report, baseline)}\n## Expected gaps and known limits\n\n${gapLines(report).join('\n')}\n\nJSON: ${files.json}\nMarkdown: ${files.md}\n`);

  if (opts.updateBaseline) {
    const verdict = gate(report, null);   // no baseline: only the report-side checks (invariants, errors, unsafe retries)
    if (!verdict.ok) {
      stderr(`baseline NOT updated: a baseline must never contain an invariant failure or an error\n${verdict.failures.map(f => `  - ${f}`).join('\n')}\n`);
      return 1;
    }
    fs.writeFileSync(baselinePath, `${JSON.stringify(report, null, 2)}\n`);
    stdout(`baseline written: ${baselinePath}\nBaselines change only deliberately: commit this file with a message that says why.\n`);
    return 0;
  }
  // The baseline covers all four suites: a run of some suites cannot be compared metric by metric, so it is gated on the checks that need no baseline
  const partial = SUITE_NAMES.some(s => !opts.suites.includes(s));
  if (partial) stdout(`partial run (${opts.suites.join(', ')}): gated on invariants, errors and unsafe retries only, not against the baseline\n`);
  if (!baseline && !partial) {
    stderr(`gate FAILED: there is no baseline at ${baselinePath}; create it once, deliberately, with: npm run eval:det -- --update-baseline\n`);
    return 1;
  }
  const verdict = gate(report, partial ? null : baseline);
  if (verdict.ok) { stdout('gate: ok\n'); return 0; }
  stderr(`gate FAILED:\n${verdict.failures.map(f => `  - ${f}`).join('\n')}\n`);
  return 1;
}

// How many trials of this run's plan a rerun will skip: the (scenario, trial) pairs already in the resume file for this model and seed, with the same fingerprint as now (the run itself also
// checks the digest). The model name is normalised like the preflight's (an untagged name means :latest), so --model jarvis-worker8 counts what a run of jarvis-worker8:latest saved.
function finishedTrials(opts, file, gitState) {
  const { readResume, keyOf } = require('./live/resume');
  const { selectScenarios } = require('./live/select');
  const { fingerprint, gitState: readGitState } = require('./live/fingerprint');
  const { withTag } = require('./live/preflight');
  const { DEFAULTS } = require('../../src/core/config');
  const plan = Object.values(selectScenarios({ suites: opts.suites, subset: opts.subset, seed: opts.seed })).flat();
  const state = gitState || readGitState();
  const prints = new Map(plan.map(s => [s.id, fingerprint(s, state)]));
  const { done } = readResume(file, { model: withTag(opts.model || DEFAULTS.ollama.model), seed: opts.seed, peek: true, fingerprints: id => prints.get(id) });
  if (!done.size) return 0;
  let n = 0;
  for (const s of plan) for (let t = 0; t < opts.trials; t++) if (done.has(keyOf(s.id, t))) n++;
  return n;
}

async function mainLive(opts, { stdout, stderr, runLive: run, gitState }) {
  const { toMarkdown } = require('./report');
  const live = run || require('./live/run').runLive;
  const resumeFile = path.join(opts.out, 'live-resume.jsonl');
  const resumed = finishedTrials(opts, resumeFile, gitState);
  if (resumed) stdout(`resuming ${resumed} finished trial${resumed > 1 ? 's' : ''} from ${resumeFile}\n`);
  const controller = new AbortController();
  let interrupts = 0;
  const onSigint = () => {
    if (++interrupts > 1) { stderr('second interrupt: ending now (finished trials are saved)\n'); process.exit(130); }
    controller.abort();
    stderr('stopping after the current trial (up to 120 s); press Ctrl-C again to end at once, finished trials are saved and a rerun resumes\n');
  };
  process.on('SIGINT', onSigint);
  try {
    const report = await live({
      suites: opts.suites, subset: opts.subset, trials: opts.trials, seed: opts.seed, model: opts.model, outDir: opts.out, signal: controller.signal,
      onProgress: p => stdout(`[${p.done}/${p.total}] ${p.id} trial ${p.trial}: ${p.status}\n`),
      onWarning: w => stderr(`warning: ${w}\n`),
    });
    stdout(`${toMarkdown(report)}\n${report.live.notes.map(n => `Note: ${n}`).join('\n')}${report.live.notes.length ? '\n' : ''}\nJSON: ${report.live.files?.json}\nMarkdown: ${report.live.files?.md}\n`);
    if (!report.live.complete) stderr(`the run is not complete${report.live.stopped ? `: ${report.live.stopped}` : ''}; run the same command again with the same --out to resume\n`);
    return report.live.complete ? 0 : 1;
  } catch (err) {
    stderr(`live run not started or failed: ${err?.message || err}\n`);
    return 1;
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}

async function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || (text => process.stdout.write(text));
  const stderr = io.stderr || (text => process.stderr.write(text));
  let opts;
  try { opts = parseArgs(argv); } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    stderr(`${err.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (opts.help) { stdout(`${USAGE}\n`); return 0; }
  const env = { ...io, stdout, stderr };
  try {
    return opts.tier === 'det' ? await mainDet(opts, env) : await mainLive(opts, env);
  } catch (err) {
    stderr(`eval failed: ${err?.stack || err}\n`);
    return 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = { main, parseArgs, runDet, gapLines, UsageError, SUITE_NAMES, BASELINE_PATH, DEFAULT_OUT };
