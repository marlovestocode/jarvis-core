'use strict';
// runDiagnose (F1): why did the live model fail these scenarios, and which change to what it is given would have fixed them?
// It takes the failed rows of a live report (or of its live-resume.jsonl), runs each failed scenario again in a CONTROL arm (the harness as it is) and in one arm per ablation
// (./ablations.js, applied through the harness `adapt` hook), N trials each, against the same pinned local model, and names the cause of each failure (./causes.js).
//   from            a live report object, or the path of a live report JSON (carries `results`) or of a live-resume.jsonl (every line carries `result`)
//   ablations       names from ABLATIONS (default: every available one); an unknown name throws; an unavailable one (retry-once) is not run and is listed in report.unavailable
//   trials, seed    trials per arm, default 3; seed defaults to the one of the source (its seedSet, or its first line), else 1. model defaults to the source's, else the config's
//   outDir          the report is written there (./report.js) and the resume file defaults to <outDir>/diagnose-resume.jsonl
//   signal          an AbortSignal: stops between trials and returns the partial report (complete false); a rerun with the same resume file skips what is saved
//   providerFactory a test seam: ({ seed, groupOf, scenario, trial, arm }) -> provider; the default pins the Ollama provider. fetch, host, gitState, turnTimeoutMs: as in live/run.js
// A failure is a row with status `fail` or `expected-gap`. An `error` row is out of scope: its id is listed under `errors` and not run. A failed id no suite defines (any more) is listed
// under `unknown` and skipped. With nothing to run the call returns at once, with no preflight (so no network): the CLI says "nothing to diagnose".
// Per scenario, in this order: the control arm (a scenario whose control passes every trial is `notReproduced` and is neither attributed nor ablated); the det cross-check (the same id and
// seed on the scripted model: if det fails too, the cause is the one of the det result, which overrides the live one, because a pipeline fault shows in the det run without a model);
// then each ablation arm. A det-sourced cause keeps the det cause's id but its lean is always `pipeline` (the scripted model measures the pipeline, so a fault that shows there is never the model's). The cause of a scenario is the MAJORITY cause over its failed control trials, a tie going to the earlier of CAUSES. An arm or a control counts only when every
// one of its trials has a result (a trial that ended in an error is not saved and is redone on the rerun), so a partial report never compares unequal samples.
// Resume: every finished trial is appended to the resume file with the arm in its key (`<id>@<arm>`); a control trial carries its attribution in `result.attribution`, so a resumed trial
// keeps its cause without a full trace.
// DiagnoseReport (see the plan, Task 3): { schemaVersion, env, startedAt, finishedAt, seed, trials, ablations, failed, unknown, errors, notReproduced, complete, stopped, resumed, warnings,
//   unavailable, det, byScenario, byCause, byCauseDet, byAblation, files? }.
//   byScenario[id] = { control: { passes, n }, cause, causeFrom: 'live'|'det', lean, evidence, arms: { [ablation]: { passes, n, delta } } }   (delta = the arm's passes minus the control's; lean is `pipeline` whenever causeFrom is `det`)
//   byCause[cause] = { count, share, lean } counts the scenarios whose cause came from the LIVE model; byCauseDet[cause] = { count, share, lean: 'pipeline' } counts the det-sourced ones, kept
//   apart so one cause bucket never mixes a model lean with a pipeline one. share is out of ALL diagnosed scenarios (both keys), so the two keys together add up to 1.
//   byAblation[name] = { recovered, of, rate, ci, netDelta }   recovered: scenarios whose arm passes more trials than the control; ci: wilson(recovered, of); netDelta: sum of the deltas
const { createHarness, envInfo } = require('../harness');
const { scoreScenario } = require('../scoring');
const { passed } = require('../scoring/metrics');
const { wilson } = require('../report/stats');
const { OLLAMA } = require('../../../src/core/net/services');
const { DEFAULTS } = require('../../../src/core/config');
const { preflight } = require('../live/preflight');
const { ollamaFactory, pinConfig } = require('../live/pin');
const { readResume, appendResume, keyOf } = require('../live/resume');
const { gitState: readGitState, fingerprint } = require('../live/fingerprint');
const { errorResult, stopMessage, isInfra, infraError, TURN_TIMEOUT_MS, MAX_INFRA_STREAK } = require('../live/run');
const { CAUSES, attribute } = require('./causes');
const { ABLATIONS, ablationNames } = require('./ablations');
const { writeDiagnose } = require('./report');
const fs = require('node:fs');
const path = require('node:path');
const { SCHEMA_VERSION } = require('../schema');

const SUITE_NAMES = ['memory', 'tools', 'longrun', 'cognitive'];
const CONTROL = 'control';
const CAUSE_ORDER = new Map(CAUSES.map((c, i) => [c.id, i]));
const LEAN = Object.fromEntries(CAUSES.map(c => [c.id, c.lean]));

const isFailure = r => r?.status === 'fail' || r?.status === 'expected-gap';
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const scenariosOf = (entry, tier, seed) => {
  const list = typeof entry === 'string' ? require(`../suites/${entry}`).scenarios : entry.scenarios;
  return list({ tier, seed }).filter(s => s.tiers.includes(tier));
};

// The rows of the source: { rows: ScenarioResult[], model, seed } (model and seed are what the source recorded, or undefined). `note(text)` gets a warning about the source (never file text).
// A live-resume.jsonl keeps foreign lines (other model, digest or commit) and repeated trials, so: model and seed are those of the NEWEST line that has one, only the lines of that model and seed
// stay (a line that records none is kept), and of repeated `id#trial` lines the LAST one stays. The count of lines dropped for another model or seed is reported through `note`.
// Errors say where, never what: a JSON.parse message can quote the file, so it is never repeated.
function readSource(from, note = () => {}) {
  if (from && typeof from === 'object') {
    if (from.tier && from.tier !== 'live') throw new Error(`--from must be a live report, not a ${from.tier} report`);
    if (!Array.isArray(from.results)) throw new Error('--from is not a live report: it has no results');
    return { rows: from.results, model: from.env?.model || from.live?.model || undefined, seed: from.seedSet?.[0] };
  }
  let text;
  try { text = fs.readFileSync(String(from), 'utf8'); } catch (err) { throw new Error(`cannot read ${from}: ${err.message}`); }
  if (String(from).endsWith('.jsonl')) {
    const lines = [];
    text.split('\n').forEach((raw, i) => {
      if (!raw.trim()) return;
      let e = null;
      try { e = JSON.parse(raw); } catch { note(`${from}: line ${i + 1} is not valid JSON: it is skipped`); return; }
      if (e && e.result && typeof e.result.status === 'string') lines.push(e);
    });
    const model = [...lines].reverse().find(e => e.model)?.model;
    const seed = [...lines].reverse().find(e => Number.isInteger(e.seed))?.seed;
    const kept = lines.filter(e => (!e.model || e.model === model) && (!Number.isInteger(e.seed) || e.seed === seed));
    if (kept.length < lines.length) note(`${from}: ${lines.length - kept.length} line${lines.length - kept.length > 1 ? 's' : ''} of another model or seed dropped (the newest line is model ${model ?? 'unknown'}, seed ${seed ?? 'unknown'}): the file mixes runs`);
    const last = new Map();   // the last line of each id#trial
    for (const e of kept) last.set(keyOf(e.id, e.trial), e);
    return { rows: [...last.values()].map(e => e.result), model, seed };
  }
  let report;
  try { report = JSON.parse(text); } catch { throw new Error(`cannot read ${from}: the file is not valid JSON`); }
  return readSource(report, note);
}

// the control cause of a scenario: the most common cause of its failed control trials, a tie going to the earlier of CAUSES
function majorityCause(controlResults) {
  const failed = controlResults.filter(r => isFailure(r) && r.attribution);
  const count = new Map();
  for (const r of failed) count.set(r.attribution.cause, (count.get(r.attribution.cause) || 0) + 1);
  const [cause] = [...count.entries()].sort((a, b) => b[1] - a[1] || (CAUSE_ORDER.get(a[0]) ?? 99) - (CAUSE_ORDER.get(b[0]) ?? 99))[0] || ['other'];
  const from = failed.find(r => r.attribution.cause === cause)?.attribution;
  return { cause, evidence: from?.evidence ?? { expected: [], offered: [], called: [], failedChecks: [] } };
}

const emptyReport = (over = {}) => ({
  schemaVersion: SCHEMA_VERSION, env: null, startedAt: null, finishedAt: null, seed: null, trials: 0, ablations: [], failed: [], unknown: [], errors: [], notReproduced: [], complete: true,
  stopped: null, resumed: 0, warnings: [], unavailable: [], det: {}, byScenario: {}, byCause: {}, byCauseDet: {}, byAblation: {}, ...over,
});

async function runDiagnose({
  from, ablations = ablationNames(), trials = 3, seed: seedArg, suites = SUITE_NAMES, outDir, resumeFile, host = OLLAMA, model: modelArg, fetch: fetchImpl,
  providerFactory, gitState, signal, onProgress, onWarning, turnTimeoutMs = TURN_TIMEOUT_MS,
} = {}) {
  const wanted = [...new Set(ablations)];
  const bad = wanted.find(n => !Object.hasOwn(ABLATIONS, n));
  if (bad !== undefined) throw new RangeError(`unknown ablation "${bad}": choose from ${Object.keys(ABLATIONS).join(', ')}`);
  const arms = wanted.filter(n => ABLATIONS[n].available);
  const unavailable = Object.entries(ABLATIONS).filter(([, a]) => !a.available).map(([name, a]) => ({ name, reason: a.reason }));

  const sourceNotes = [];
  const source = readSource(from, text => { sourceNotes.push(text); try { onWarning?.(text); } catch { /* a progress sink must not stop the run */ } });
  const seed = seedArg ?? source.seed ?? 1;
  const failed = [...new Set(source.rows.filter(isFailure).map(r => r.id))].sort(byId);
  const errors = [...new Set(source.rows.filter(r => r.status === 'error').map(r => r.id))].filter(id => !failed.includes(id)).sort(byId);
  const liveScenarios = new Map(suites.flatMap(entry => scenariosOf(entry, 'live', seed)).map(s => [s.id, s]));
  const unknown = failed.filter(id => !liveScenarios.has(id));
  const todo = failed.filter(id => liveScenarios.has(id));
  const model = modelArg || source.model || DEFAULTS.ollama.model;
  const startedAt = new Date().toISOString();
  const head = { seed, trials, ablations: arms, failed, unknown, errors, unavailable };
  if (!todo.length) return emptyReport({ ...head, warnings: sourceNotes, env: envInfo({ model }), startedAt, finishedAt: new Date().toISOString() });

  // ---- the run: preflight, resume, then arms ----
  const realFetch = fetchImpl || globalThis.fetch.bind(globalThis);   // captured now: the harness swaps globalThis.fetch for every run
  const pre = await preflight({ host, model, fetch: realFetch });
  if (!pre.ok) throw new Error(pre.error);
  const warnings = [...sourceNotes, ...pre.warnings];
  const warn = text => { warnings.push(text); try { onWarning?.(text); } catch { /* a progress sink must not stop the run */ } };
  pre.warnings.forEach(w => { try { onWarning?.(w); } catch { /* same */ } });

  const state = gitState || readGitState();
  const file = resumeFile || (outDir ? path.join(outDir, 'diagnose-resume.jsonl') : null);
  const armNames = [CONTROL, ...arms];
  const prints = new Map(todo.flatMap(id => armNames.map(arm => [`${id}@${arm}`, fingerprint(liveScenarios.get(id), state)])));
  const { done, warnings: resumeWarnings } = readResume(file, { model: pre.model, digest: pre.digest, seed, fingerprints: key => prints.get(key) });
  resumeWarnings.forEach(warn);

  const factory = providerFactory || ollamaFactory({ host, model: pre.model, digest: pre.digest, fetch: realFetch });
  const harnesses = new Map();
  const harnessOf = arm => {
    if (!harnesses.has(arm)) harnesses.set(arm, createHarness({ tier: 'live', providerFactory: args => factory({ ...args, arm }), seed, modelTimeoutMs: turnTimeoutMs, ...(arm === CONTROL ? {} : { adapt: ABLATIONS[arm].adapt }) }));
    return harnesses.get(arm);
  };

  let finished = 0, resumed = 0, halted = false, stopReason = null, streak = 0, incomplete = false;

  // the results of one arm of one scenario, from the resume file or from a run; stops early when the run is halted
  async function runArm(scenario, arm) {
    const key = `${scenario.id}@${arm}`;
    const out = [];
    for (let trial = 0; trial < trials; trial++) {
      const prior = done.get(keyOf(key, trial));
      if (prior) { out.push(prior.result); finished++; resumed++; continue; }
      if (halted) break;
      if (signal?.aborted) { halted = true; break; }
      let result, trace = null;
      try {
        const run = await harnessOf(arm).run(scenario, { trial });
        trace = run.trace;
        const infra = run.trace.error ? null : infraError(run.trace);
        result = infra ? errorResult(scenario, trial, infra) : scoreScenario(scenario, run.trace, run.state);
        if (arm === CONTROL && isFailure(result)) {
          const { cause, lean, evidence } = attribute(result, scenario, run.trace);
          result = { ...result, attribution: { cause, lean, evidence } };
        }
      } catch (err) { result = errorResult(scenario, trial, err?.message || err); }
      // an error result is reported but never saved: the trial is not done, and a rerun redoes it
      if (result.status !== 'error') appendResume(file, { id: key, trial, model: pre.model, digest: pre.digest, seed, fp: prints.get(key), result, trace });
      out.push(result);
      finished++;
      try { onProgress?.({ done: finished, id: scenario.id, arm, trial, status: result.status }); } catch { /* a progress sink must not stop the run */ }
      if (isInfra(result)) streak++;
      else if (result.status !== 'error') streak = 0;
      if (streak >= MAX_INFRA_STREAK) { stopReason = stopMessage(streak, result.error); warn(stopReason); halted = true; }
    }
    return out;
  }
  // an arm counts only when every trial has an answer
  const whole = results => results.length === trials && results.every(r => r.status !== 'error');
  const countOf = results => ({ passes: results.filter(passed).length, n: results.length });

  // the same id and seed on the scripted model: { state: 'pass'|'fail'|'n/a', attribution? }
  const detScenarios = new Map(suites.flatMap(entry => scenariosOf(entry, 'det', seed)).map(s => [s.id, s]));
  async function detOf(id) {
    const scenario = detScenarios.get(id);
    if (!scenario) return { state: 'n/a' };
    try {
      const run = await createHarness({ tier: 'det', seed }).run(scenario);
      const result = scoreScenario(scenario, run.trace, run.state);
      if (result.status === 'error') { warn(`det cross-check of ${id} ended in an error: it is not used`); return { state: 'n/a' }; }
      return isFailure(result) ? { state: 'fail', attribution: attribute(result, scenario, run.trace) } : { state: 'pass' };
    } catch (err) { warn(`det cross-check of ${id} could not run (${err?.message || err}): it is not used`); return { state: 'n/a' }; }
  }

  const det = {}, byScenario = {}, notReproduced = [];
  for (const id of todo) {
    if (halted) break;
    const scenario = liveScenarios.get(id);
    const control = await runArm(scenario, CONTROL);
    if (!whole(control)) { incomplete = true; continue; }
    const detRun = await detOf(id);
    det[id] = detRun.state;
    if (control.every(passed)) { notReproduced.push(id); continue; }
    const live = majorityCause(control);
    const viaDet = detRun.state === 'fail' && detRun.attribution?.cause;
    const cause = viaDet || live.cause;
    const entry = { control: countOf(control), cause, causeFrom: viaDet ? 'det' : 'live', lean: viaDet ? 'pipeline' : (LEAN[cause] ?? 'mixed'), evidence: viaDet ? detRun.attribution.evidence : live.evidence, arms: {} };
    for (const arm of arms) {
      const results = await runArm(scenario, arm);
      if (!whole(results)) { incomplete = true; continue; }
      const c = countOf(results);
      entry.arms[arm] = { ...c, delta: c.passes - entry.control.passes };
    }
    byScenario[id] = entry;
  }
  if (halted) incomplete = true;

  const attributed = Object.keys(byScenario);
  const byCause = {}, byCauseDet = {};
  for (const c of CAUSES) {
    const live = attributed.filter(id => byScenario[id].cause === c.id && byScenario[id].causeFrom !== 'det').length;
    const viaDet = attributed.filter(id => byScenario[id].cause === c.id && byScenario[id].causeFrom === 'det').length;
    if (live) byCause[c.id] = { count: live, share: live / attributed.length, lean: c.lean };
    if (viaDet) byCauseDet[c.id] = { count: viaDet, share: viaDet / attributed.length, lean: 'pipeline' };
  }
  const byAblation = {};
  for (const arm of arms) {
    const rows = attributed.map(id => byScenario[id].arms[arm]).filter(Boolean);
    const recovered = rows.filter(r => r.delta > 0).length;
    byAblation[arm] = { recovered, of: rows.length, rate: rows.length ? recovered / rows.length : 0, ci: wilson(recovered, rows.length), netDelta: rows.reduce((n, r) => n + r.delta, 0) };
  }

  const report = emptyReport({
    ...head, env: envInfo({ model: pre.model, modelDigest: pre.digest, config: pinConfig({ host, model: pre.model }) }), startedAt, finishedAt: new Date().toISOString(),
    notReproduced, complete: !incomplete, stopped: stopReason, resumed, warnings, det, byScenario, byCause, byCauseDet, byAblation,
  });
  if (outDir) report.files = writeDiagnose(report, outDir);   // set after the write: the paths are not in the file itself
  return report;
}

module.exports = { runDiagnose, majorityCause, isFailure, CONTROL };
