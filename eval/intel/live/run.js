'use strict';
// The live tier: the same scenarios as the det tier, run through the same harness against the REAL local model (Ollama), N trials each, so the report says how well the
// actual model does (rates with Wilson intervals), where the det tier only says whether the pipeline is right.
//
// SAFETY (all three are asserted in test/eval-intel-live.test.js):
//   sandbox    the harness is unchanged: stub hosts, fixture/denied fetch for everything but the model, a temp data dir per run. The model is the only thing here that has a
//              network, and it is local: the Ollama provider refuses a non-local host and preflight refuses one before the first request. The real PC is never touched.
//   pinned     one model for the whole run (./pin.js): routing, a fast model or a retry cannot swap it. Model and digest are recorded in report.env
//   resumable  every finished trial is appended to a JSONL file (./resume.js); a rerun skips what is done. A full run takes hours
// And it is honest about a shared GPU: preflight warns when another model is loaded or the pinned one is already in use (the JARVIS that starts with Windows uses the same
// Ollama), the warnings go to onWarning and into report.live.warnings, and latency numbers are not to be trusted then.
// Nothing here runs in `npm test` against Ollama: the tests give runLive a fake fetch and a fake providerFactory.
//
// runLive({ suites, subset = 'smoke', trials = 3, outDir, resumeFile, host, model, fetch, onProgress, onWarning, signal, seed, turnTimeoutMs, providerFactory }) → Report
//   suites          names under ../suites or { name, scenarios } (default: memory, tools, longrun, cognitive)
//   subset          'smoke' (up to 10 per suite, ./select.js) or 'full'
//   host, model     default http://127.0.0.1:11434 and DEFAULTS.ollama.model (production config may name another, e.g. jarvis-worker8: pass --model to match)
//   fetch           the fetch of preflight and of the Ollama provider (default: the real one, captured here before the harness replaces it)
//   onProgress      ({ done, total, id, trial, status }) after each trial that ran; done counts the trials resumed from the file too
//   errors          an error result (timeout, Ollama gone, a crash) is NOT written to the resume file, so a rerun redoes it; 3 infrastructure errors in a row stop the run (live.stopped).
//                   A crash of the harness is not infrastructure: it neither counts toward the stop nor ends the streak, so one scenario that always crashes cannot stall the run
//   signal          an AbortSignal: stops between trials and returns the partial report (live.complete false)
//   gitState        a test seam: { gitSha, dirty, tree } of the code under test (default: read from git); it goes into the fingerprint of every saved trial (./fingerprint.js)
//   providerFactory a test seam: ({ seed, groupOf, scenario, trial }) → provider; the default pins the Ollama provider
//   returns         the T7 report (tier 'live', Wilson intervals) plus report.live = { subset, trials, model, digest, host, warnings, total, resumed, complete (every trial has a saved result), stopped (reason or null), notes, files? }
// A rejected promise means the run could not start (preflight failed): its message says what to do. A trial that fails or times out is a result, never a throw.
const path = require('node:path');
const { createHarness, envInfo } = require('../harness');
const { scoreScenario } = require('../scoring');
const { buildReport, writeReport } = require('../report');
const { OLLAMA } = require('../../../src/core/net/services');
const { DEFAULTS } = require('../../../src/core/config');
const { preflight } = require('./preflight');
const { selectScenarios } = require('./select');
const { ollamaFactory, pinConfig } = require('./pin');
const { readResume, appendResume, keyOf } = require('./resume');
const { gitState: readGitState, fingerprint } = require('./fingerprint');

const TURN_TIMEOUT_MS = 120000;
const MAX_INFRA_STREAK = 3;   // this many infrastructure errors in a row: the model or its host is gone, so the run stops instead of burning the rest of the plan

// a trial the harness or the scorer could not finish is an error result (counted, never a crash)
function errorResult(scenario, trial, message) {
  return { id: scenario.id, suite: scenario.suite, tier: 'live', trial, tags: scenario.tags || [], expectedGap: scenario.expectedGap || null, status: 'error', checks: [], invariants: [], counts: {}, error: String(message) };
}

// What a turn reports when the model or its host failed, not the answer: a timeout (the 120 s per-turn limit), Ollama gone mid-run, a pin violation. Such a trial is an
// error result with no counts (the same as a harness error), never a quiet fail: a stuck GPU must not read as a model that answers wrongly.
const INFRA = /timed out|Ollama is not running|pin violated/i;
const isInfra = result => result.status === 'error' && INFRA.test(String(result.error));
const infraError = trace => (trace.turns || []).map(t => t.result?.error).find(e => e && INFRA.test(e)) || null;

// Why the run stopped. Ollama is named only when the last error says the model or its host failed; any other error is worded without a cause (the same words would send the user to
// restart a healthy Ollama)
const stopMessage = (streak, error) => (INFRA.test(String(error))
  ? `Ollama stopped answering (${streak} trials in a row ended in an error, the last: ${error}); restart it, then rerun with the same --out to resume`
  : `${streak} trials in a row ended in an error, the last: ${error}; find the cause, then rerun with the same --out to resume`);

async function runLive({
  suites, subset = 'smoke', trials = 3, outDir, resumeFile, host = OLLAMA, model: modelArg, fetch: fetchImpl, onProgress, onWarning,
  signal, seed = 1, turnTimeoutMs = TURN_TIMEOUT_MS, providerFactory, gitState = readGitState(),
} = {}) {
  const model = modelArg || DEFAULTS.ollama.model;
  const realFetch = fetchImpl || globalThis.fetch.bind(globalThis);   // captured now: the harness swaps globalThis.fetch for every run
  const pre = await preflight({ host, model, fetch: realFetch });
  if (!pre.ok) throw new Error(pre.error);
  const warnings = [...pre.warnings];
  const warn = text => { warnings.push(text); try { onWarning?.(text); } catch { /* a progress sink must not stop the run */ } };
  pre.warnings.forEach(w => { try { onWarning?.(w); } catch { /* same */ } });

  const selected = selectScenarios({ suites, subset, seed });
  const plan = Object.values(selected).flat();
  const total = plan.length * trials;
  const file = resumeFile || (outDir ? path.join(outDir, 'live-resume.jsonl') : null);
  const prints = new Map(plan.map(s => [s.id, fingerprint(s, gitState)]));
  const { done, warnings: resumeWarnings } = readResume(file, { model: pre.model, digest: pre.digest, seed, fingerprints: id => prints.get(id) });
  resumeWarnings.forEach(warn);

  const factory = providerFactory || ollamaFactory({ host, model: pre.model, digest: pre.digest, fetch: realFetch });
  const harness = createHarness({ tier: 'live', providerFactory: factory, seed, modelTimeoutMs: turnTimeoutMs });
  const startedAt = new Date().toISOString();
  const results = [];
  let finished = 0, resumed = 0, stopped = false, stopReason = null, streak = 0;

  trials: for (const scenario of plan) {
    for (let trial = 0; trial < trials; trial++) {
      const prior = done.get(keyOf(scenario.id, trial));
      if (prior) { results.push(prior.result); finished++; resumed++; continue; }
      if (signal?.aborted) { stopped = true; continue; }
      let result, trace = null;
      try {
        const run = await harness.run(scenario, { trial });
        trace = run.trace;
        const infra = run.trace.error ? null : infraError(run.trace);
        result = infra ? errorResult(scenario, trial, infra) : scoreScenario(scenario, run.trace, run.state);
      } catch (err) { result = errorResult(scenario, trial, err?.message || err); }
      // An error result (a timeout, Ollama gone, a harness crash) is reported but never saved: the trial is not done, and a rerun redoes it
      if (result.status !== 'error') appendResume(file, { id: scenario.id, trial, model: pre.model, digest: pre.digest, seed, fp: prints.get(scenario.id), result, trace });
      results.push(result);
      finished++;
      try { onProgress?.({ done: finished, total, id: scenario.id, trial, status: result.status }); } catch { /* a progress sink must not stop the run */ }
      if (isInfra(result)) streak++;
      else if (result.status !== 'error') streak = 0;   // an answer: the model is there. A harness crash says nothing about it
      if (streak >= MAX_INFRA_STREAK) {
        stopReason = stopMessage(streak, result.error);
        warn(stopReason);
        stopped = true;
        break trials;
      }
    }
  }

  const notes = modelArg ? [] : [`model not given: ${pre.model} is the default of the config; production config may name a different model (e.g. jarvis-worker8); pass --model to match`];
  const env = envInfo({ model: pre.model, modelDigest: pre.digest, config: pinConfig({ host, model: pre.model }) });
  const report = buildReport({ tier: 'live', env, results, seedSet: [seed], startedAt, finishedAt: new Date().toISOString() });
  report.live = { subset, trials, model: pre.model, digest: pre.digest, host, warnings, total, resumed, complete: !stopped && results.every(r => r.status !== 'error'), stopped: stopReason, notes };
  if (outDir) report.live.files = writeReport(report, outDir);   // set after the write: the paths are not in the file itself
  return report;
}

module.exports = { runLive, errorResult, stopMessage, isInfra, infraError, TURN_TIMEOUT_MS, MAX_INFRA_STREAK, INFRA };
