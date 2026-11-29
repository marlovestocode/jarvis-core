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
// Subcommands (the first argument, before any flag; each has its own flags, see SUBCOMMANDS below and the README):
//   diagnose --from PATH [--ablations a,b] [--trials N] [--seed N] [--model NAME] [--out DIR]   why did the live model fail, and which ablation recovers it (./diagnose, README "Diagnose (F1)")
//   replay --offline [--history DIR] [--out DIR]   flag the owner's real turns that look like failures, from the chat history alone; prints counts and file paths only, never chat text (./replay, README "Replay (F2)")
//   replay --rerun [--from PATH] [--history DIR] [--trials N] [--model NAME] [--out DIR]   put the flagged turns to today's JARVIS again on the local model (uses the GPU; preflight first), tools played back; counts only
//   summary [--diagnose PATH] [--offline PATH] [--rerun PATH]   one table of the causes: our failing scenarios, the owner's flagged turns, and those still failing today (./summary.js)
// main(argv, io) is the testable entry: io = { stdout, stderr, runDet, runLive, runDiagnose, runRerun, env, outDir, baselinePath, gitState } (all optional; env is what the history folder is resolved from) -> Promise<exit code>. parseArgs and runDet are exported too.
const fs = require('node:fs');
const path = require('node:path');

const { ABLATIONS } = require('./diagnose/ablations');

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

// argv -> Map(flag name -> value, or true for a flag that takes none). Accepts --flag value and --flag=value. Throws UsageError. Shared by the tiers and every subcommand.
function collectFlags(argv, { noValue = NO_VALUE, valueFlags = VALUE_FLAGS } = {}) {
  const got = new Map();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new UsageError(`unexpected argument "${arg}"`);
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq < 0 ? undefined : eq);
    if (!noValue.has(name) && !valueFlags.has(name)) throw new UsageError(`unknown flag --${name}`);
    if (got.has(name)) throw new UsageError(`--${name} given twice`);
    if (noValue.has(name)) {
      if (eq >= 0) throw new UsageError(`--${name} takes no value`);
      got.set(name, true);
      continue;
    }
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined || value === '' || (eq < 0 && value.startsWith('--'))) throw new UsageError(`--${name} needs a value`);
    got.set(name, value);
  }
  return got;
}

// argv (without node and the script) -> { tier, suites, subset, trials, seed, out, updateBaseline, model, help }. Throws UsageError. Accepts --flag value and --flag=value.
function parseArgs(argv) {
  const got = collectFlags(argv);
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
  try {
    const report = await withInterrupt(stderr, signal => live({
      suites: opts.suites, subset: opts.subset, trials: opts.trials, seed: opts.seed, model: opts.model, outDir: opts.out, signal,
      onProgress: p => stdout(`[${p.done}/${p.total}] ${p.id} trial ${p.trial}: ${p.status}\n`),
      onWarning: w => stderr(`warning: ${w}\n`),
    }));
    stdout(`${toMarkdown(report)}\n${report.live.notes.map(n => `Note: ${n}`).join('\n')}${report.live.notes.length ? '\n' : ''}\nJSON: ${report.live.files?.json}\nMarkdown: ${report.live.files?.md}\n`);
    if (!report.live.complete) stderr(`the run is not complete${report.live.stopped ? `: ${report.live.stopped}` : ''}; run the same command again with the same --out to resume\n`);
    return report.live.complete ? 0 : 1;
  } catch (err) {
    stderr(`live run not started or failed: ${err?.message || err}\n`);
    return 1;
  }
}

// ---- subcommands ----------------------------------------------------------------------------------------------------------------

const DIAGNOSE_USAGE = `usage: node eval/intel/cli.js diagnose --from PATH [--ablations a,b] [--trials N] [--seed N] [--model NAME] [--out DIR]
  --from       a live report JSON or a live-resume.jsonl: its failed rows (fail, expected-gap) are diagnosed
  --ablations  comma list of: ${Object.keys(ABLATIONS).join(', ')} (default: every available one)
  --trials     trials per arm, default 3
  --seed       default: the one of the report, else 1
  --model      the Ollama model, default: the one of the report (pass the production model, e.g. jarvis-worker8)
  --out        report directory, default eval/intel/out/diagnose (it also holds diagnose-resume.jsonl: run the same command again to resume)`;

function parseDiagnose(argv) {
  const got = collectFlags(argv, { noValue: new Set(['help']), valueFlags: new Set(['from', 'ablations', 'trials', 'seed', 'model', 'out']) });
  if (got.has('help')) return { help: true };
  if (!got.has('from')) throw new UsageError('--from is required: the path of a live report JSON or live-resume.jsonl');
  const ablations = got.has('ablations') ? [...new Set(got.get('ablations').split(',').map(s => s.trim()).filter(Boolean))] : undefined;
  if (ablations && !ablations.length) throw new UsageError('--ablations needs at least one name');
  const unknown = ablations?.find(a => !Object.hasOwn(ABLATIONS, a));
  if (unknown !== undefined) throw new UsageError(`unknown ablation "${unknown}": choose from ${Object.keys(ABLATIONS).join(', ')}`);
  return {
    from: path.resolve(got.get('from')), ablations,
    trials: got.has('trials') ? wholeNumber('trials', got.get('trials'), 1) : 3,
    seed: got.has('seed') ? wholeNumber('seed', got.get('seed'), 0) : undefined,
    model: got.get('model') || undefined,
    out: path.resolve(got.get('out') || path.join(DEFAULT_OUT, 'diagnose')),
  };
}

async function mainDiagnose(opts, { stdout, stderr, runDiagnose: run, gitState }) {
  const { runDiagnose, toDiagnoseMarkdown } = require('./diagnose');
  const diagnose = run || runDiagnose;
  try {
    const report = await withInterrupt(stderr, signal => diagnose({
      from: opts.from, ablations: opts.ablations, trials: opts.trials, seed: opts.seed, model: opts.model, outDir: opts.out, signal, ...(gitState ? { gitState } : {}),
      onProgress: p => stdout(`[${p.done}] ${p.id}@${p.arm} trial ${p.trial}: ${p.status}\n`),
      onWarning: w => stderr(`warning: ${w}\n`),
    }));
    if (!report.failed.length) {
      stdout(`nothing to diagnose\n${report.errors.length ? `${report.errors.length} error row${report.errors.length > 1 ? 's are' : ' is'} out of scope\n` : ''}`);
      return 0;
    }
    stdout(`${toDiagnoseMarkdown(report)}${report.files ? `\nJSON: ${report.files.json}\nMarkdown: ${report.files.md}\n` : ''}`);
    if (report.resumed) stdout(`resumed ${report.resumed} finished trial${report.resumed > 1 ? 's' : ''} from ${path.join(opts.out, 'diagnose-resume.jsonl')}\n`);
    if (!report.complete) stderr(`the run is not complete${report.stopped ? `: ${report.stopped}` : ''}; run the same command again with the same --out to resume\n`);
    return report.complete ? 0 : 1;
  } catch (err) {
    stderr(`diagnose not started or failed: ${err?.message || err}\n`);
    return 1;
  }
}

const REPLAY_MODES = ['offline', 'rerun'];   // exactly one is required
const REPLAY_USAGE = `usage: node eval/intel/cli.js replay --offline [--history DIR] [--out DIR]
       node eval/intel/cli.js replay --rerun [--from PATH] [--history DIR] [--trials N] [--model NAME] [--out DIR]
  --offline   read the owner's chat history and flag the turns that look like failures (a correction, a repeat, an unbacked claim, an ungrounded figure, an unhandled tool error, an error, a stop)
  --rerun     put the flagged turns to today's JARVIS again, on the local model, with the owner's chat before each turn as history and the recorded tool results played back. It USES THE GPU
              (preflight runs first), so run it when nothing else needs the model; Ctrl-C stops between trials and a rerun with the same --out resumes
  --from      rerun only: offline.json or flagged.jsonl of the offline pass, default <out>/offline.json
  --trials    rerun only: runs per turn, default 1
  --model     rerun only: the Ollama model, default the one of the config (pass the production model, e.g. jarvis-worker8)
  --history   the history folder, default JARVIS_DATA_DIR/history, else %APPDATA%/jarvis-core/history. It is only read: nothing in it is moved, written or deleted
  --out       report directory, default eval/intel/out/replay. flagged.jsonl and rerun.jsonl there hold chat-derived data; the console shows counts and paths only`;

const RERUN_ONLY = ['from', 'trials', 'model'];

function parseReplay(argv) {
  const got = collectFlags(argv, { noValue: new Set(['help', ...REPLAY_MODES]), valueFlags: new Set(['history', 'out', ...RERUN_ONLY]) });
  if (got.has('help')) return { help: true };
  const modes = REPLAY_MODES.filter(m => got.has(m));
  if (modes.length !== 1) throw new UsageError(`give exactly one of ${REPLAY_MODES.map(m => `--${m}`).join(', ')}`);
  const bad = modes[0] === 'offline' ? RERUN_ONLY.find(f => got.has(f)) : undefined;
  if (bad) throw new UsageError(`--${bad} applies to --rerun only`);
  const out = path.resolve(got.get('out') || path.join(DEFAULT_OUT, 'replay'));
  return {
    mode: modes[0], history: got.has('history') ? path.resolve(got.get('history')) : undefined, out,
    from: got.has('from') ? path.resolve(got.get('from')) : path.join(out, 'offline.json'),
    trials: got.has('trials') ? wholeNumber('trials', got.get('trials'), 1) : 1,
    model: got.get('model') || undefined,
  };
}

const row = (name, n) => `  ${name.padEnd(24)}${n}\n`;

// Counts and paths only: a history error names no file text (the reader drops parse messages), and nothing of a chat is printed.
async function mainReplay(opts, io) {
  return opts.mode === 'rerun' ? mainRerun(opts, io) : mainOffline(opts, io);
}

async function mainOffline(opts, { stdout, stderr, env }) {
  const { historyDir } = require('./replay/history');
  const { runOffline } = require('./replay/offline');
  try {
    const dir = historyDir({ dir: opts.history, env: env || process.env });
    const r = await runOffline({ dir, outDir: opts.out });
    stdout(`replay --offline: counts only, no chat text is printed
${row('chats', r.chats)}${row('turns', r.turns)}${row('flagged', r.flagged)}${row('memory-dependent', r.memoryDependent)}`
      + `${row('skipped: malformed', r.skipped.malformed)}${row('skipped: empty', r.skipped.empty)}${row('excluded: other speaker', r.skipped.excludedSpeaker)}${row('excluded turns', r.excludedTurns)}`
      + `by flag
${Object.entries(r.byFlag).map(([k, n]) => row(k, n)).join('')}by cause
${Object.entries(r.byCause).map(([k, n]) => row(k, n)).join('')}`
      + `flagged turns: ${r.files.flagged}
JSON: ${r.files.json}
Markdown: ${r.files.md}
`);
    return 0;
  } catch (err) {
    stderr(`replay failed: ${err?.message || err}
`);
    return 1;
  }
}

async function mainRerun(opts, { stdout, stderr, env, runRerun: run, gitState }) {
  const { historyDir } = require('./replay/history');
  const rerun = run || require('./replay/rerun').runRerun;
  try {
    const dir = historyDir({ dir: opts.history, env: env || process.env });
    const r = await withInterrupt(stderr, signal => rerun({
      dir, outDir: opts.out, from: opts.from, trials: opts.trials, model: opts.model, signal, ...(gitState ? { gitState } : {}),
      onProgress: p => stdout(`[${p.done}/${p.total}] ${p.outcome}\n`),
      onWarning: w => stderr(`warning: ${w}\n`),
    }));
    if (!r.files) {
      stdout(`nothing to re-run${r.missing ? `: ${r.missing} flagged turn${r.missing > 1 ? 's are' : ' is'} no longer in the history` : ''}\n`);
      return 0;
    }
    if (r.resumed) stdout(`resumed ${r.resumed} finished trial${r.resumed > 1 ? 's' : ''} from ${path.join(opts.out, 'rerun-resume.jsonl')}\n`);
    const mem = r.memoryDependent;
    stdout(`replay --rerun: counts only, no chat text is printed
${row('trials', r.total)}${row('still fails', r.stillFails)}${row('now passes', r.nowPasses)}${row('unreplayable', r.unreplayable)}${row('unjudged', r.unjudged)}${row('guard caught', r.guardCaught)}`
      + `${row('memory: still fails', mem.stillFails)}${row('memory: now passes', mem.nowPasses)}${row('memory: unreplayable', mem.unreplayable)}${row('memory: unjudged', mem.unjudged)}${row('memory: guard caught', mem.guardCaught)}${row('not in history', r.missing)}`
      + `still failing, by cause
${Object.entries(r.byCause).map(([k, n]) => row(k, n)).join('')}`
      + `outcomes: ${r.files.jsonl}
JSON: ${r.files.json}
Markdown: ${r.files.md}
`);
    if (!r.complete) stderr(`the run is not complete${r.stopped ? `: ${r.stopped}` : ''}; run the same command again with the same --out to resume\n`);
    return r.complete ? 0 : 1;
  } catch (err) {
    stderr(`replay --rerun not started or failed: ${err?.message || err}\n`);
    return 1;
  }
}

// ---- summary ----

const SUMMARY_USAGE = `usage: node eval/intel/cli.js summary [--diagnose PATH] [--offline PATH] [--rerun PATH]
  --diagnose  a diagnose report JSON, default the newest *-diagnose.json under eval/intel/out/
  --offline   an offline.json of replay --offline, default the newest one under eval/intel/out/
  --rerun     a rerun.json of replay --rerun, default the newest one under eval/intel/out/
  One table of the causes: our failing scenarios, the owner's flagged real turns, and those still failing today. Counts only. A report that is not there counts 0.`;

const SUMMARY_KINDS = { diagnose: /-diagnose\.json$/, offline: /^offline\.json$/, rerun: /^rerun\.json$/ };

function parseSummary(argv) {
  const got = collectFlags(argv, { noValue: new Set(['help']), valueFlags: new Set(Object.keys(SUMMARY_KINDS)) });
  if (got.has('help')) return { help: true };
  return Object.fromEntries(Object.keys(SUMMARY_KINDS).map(k => [k, got.has(k) ? path.resolve(got.get(k)) : undefined]));
}

// the newest file under dir whose name matches the kind (only names and times are read, never content)
function newestOf(dir, pattern) {
  let best = null;
  const walk = d => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (pattern.test(e.name)) { const at = fs.statSync(p).mtimeMs; if (!best || at > best.at) best = { p, at }; }
    }
  };
  walk(dir);
  return best?.p;
}

async function mainSummary(opts, { stdout, stderr, outDir = DEFAULT_OUT }) {
  const { summarize, toSummaryMarkdown } = require('./summary');
  const reports = {};
  for (const [kind, pattern] of Object.entries(SUMMARY_KINDS)) {
    const file = opts[kind] || newestOf(outDir, pattern);
    if (!file) continue;
    try { reports[kind] = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {   // the parse message is dropped: it can quote the file
      stderr(`summary failed: cannot read ${file} as a ${kind} report\n`);
      return 1;
    }
  }
  stdout(toSummaryMarkdown(summarize(reports)));
  return 0;
}

// A subcommand is { parse(argv without its name) -> opts (throws UsageError; { help: true } for --help), usage, run(opts, io) -> Promise<exit code> }. main() dispatches on the first argument
// when it names one, before the --tier parse. A new subcommand is one more entry here: it reuses collectFlags, withInterrupt and wholeNumber.
const SUBCOMMANDS = { diagnose: { parse: parseDiagnose, usage: DIAGNOSE_USAGE, run: mainDiagnose }, replay: { parse: parseReplay, usage: REPLAY_USAGE, run: mainReplay }, summary: { parse: parseSummary, usage: SUMMARY_USAGE, run: mainSummary } };

// Runs run(signal) with Ctrl-C wired to the signal: the first one stops the run after the current trial, the second ends the process at once. Finished trials are saved either way.
async function withInterrupt(stderr, run) {
  const controller = new AbortController();
  let interrupts = 0;
  const onSigint = () => {
    if (++interrupts > 1) { stderr('second interrupt: ending now (finished trials are saved)\n'); process.exit(130); }
    controller.abort();
    stderr('stopping after the current trial (up to 120 s); press Ctrl-C again to end at once, finished trials are saved and a rerun resumes\n');
  };
  process.on('SIGINT', onSigint);
  try { return await run(controller.signal); } finally { process.removeListener('SIGINT', onSigint); }
}

async function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || (text => process.stdout.write(text));
  const stderr = io.stderr || (text => process.stderr.write(text));
  const sub = Object.hasOwn(SUBCOMMANDS, argv[0]) ? SUBCOMMANDS[argv[0]] : null;
  let opts;
  try { opts = sub ? sub.parse(argv.slice(1)) : parseArgs(argv); } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    stderr(`${err.message}\n\n${sub ? sub.usage : USAGE}\n`);
    return 2;
  }
  if (opts.help) { stdout(`${sub ? sub.usage : USAGE}\n`); return 0; }
  const env = { ...io, stdout, stderr };
  try {
    if (sub) return await sub.run(opts, env);
    return opts.tier === 'det' ? await mainDet(opts, env) : await mainLive(opts, env);
  } catch (err) {
    stderr(`eval failed: ${err?.stack || err}\n`);
    return 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = { main, parseArgs, parseDiagnose, parseReplay, parseSummary, runDet, gapLines, UsageError, SUITE_NAMES, BASELINE_PATH, DEFAULT_OUT };
