'use strict';
// The resume file of a live run: JSONL, one finished trial per line, { id, trial, model, digest, seed, fp, result, trace? }, appended as each trial ends so a crash, a Ctrl-C or a
// closed lid costs at most the trial in flight. A rerun reads it and skips the (id, trial) pairs already there.
//   corrupt line      (an interrupted write) is ignored with a warning and the file is rewritten without it (temp file, then rename: never in place), so the next append does not glue
//                     onto half a line; its trial is redone. An append first makes sure the file ends with a newline, so a valid last line without one is not glued to either
//   error results     are never written (see run.js): a trial that ended on a timeout or a dead Ollama is not done, and a rerun redoes it
//   another model     a line recorded for a different model, digest or seed is not reused (a run must report one model, and a seed builds other scenarios), with a warning. A line from
//                     before the seed was recorded counts as the seed asked for
//   fingerprint       fp (./fingerprint.js) says which scenario and which code the trial ran on. A line whose fp differs from the current run's, or that has none, is foreign: it is redone,
//                     with a warning that says how many and why. A line for an id outside the run's plan is left alone
//   trace             a compact trace (what was asked and answered, which tools ran), kept only when it fits the cap: the line is for a human to look at, the result is what counts
const fs = require('node:fs');
const path = require('node:path');
const { foreignReason } = require('./fingerprint');

const TRACE_CAP = 12000;
const cut = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };
const keyOf = (id, trial) => `${id}#${trial}`;

function compactTrace(trace) {
  if (!trace) return undefined;
  const out = { error: trace.error ?? null, turns: (trace.turns || []).map(t => ({ step: t.stepIndex, text: cut(t.text, 300), reply: cut(t.reply, 600), ms: t.ms, tools: (t.toolRuns || []).map(r => r.name), error: t.result?.error ?? null })) };
  return JSON.stringify(out).length <= TRACE_CAP ? out : undefined;
}

const valid = e => e && typeof e === 'object' && typeof e.id === 'string' && Number.isInteger(e.trial) && e.result && typeof e.result.status === 'string';

// → { done: Map(key → entry), warnings: string[] } ; a missing file is an empty map
// peek: look only (the CLI counts what a rerun will skip before the run starts): the digest is not checked, since only the run's preflight knows it, and the file is never rewritten, so
// the run's own read still sees and reports a corrupt line
// fingerprints: id -> the current fingerprint of that scenario (undefined for an id outside the plan); omitted, nothing is checked
function readResume(file, { model = null, digest = null, seed = null, peek = false, fingerprints = null } = {}) {
  const done = new Map(), warnings = [];
  if (!file || !fs.existsSync(file)) return { done, warnings };
  const keep = [];
  let corrupt = 0, foreign = 0;
  const stale = { scenario: 0, code: 0, unrecorded: 0 };
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e = null;
    try { e = JSON.parse(line); } catch { /* counted below */ }
    if (!valid(e)) { corrupt++; continue; }
    keep.push(line);
    if ((e.model ?? model) !== model || (!peek && (e.digest ?? digest) !== digest) || (e.seed ?? seed) !== seed) { foreign++; continue; }
    const current = fingerprints?.(e.id);
    const why = current ? foreignReason(e.fp, current) : null;
    if (why) { stale[why]++; continue; }
    if (!done.has(keyOf(e.id, e.trial))) done.set(keyOf(e.id, e.trial), e);
  }
  if (corrupt && !peek) {
    warnings.push(`resume file ${file}: ignored ${corrupt} corrupt line${corrupt > 1 ? 's' : ''} (an interrupted write); those trials are redone`);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, keep.length ? `${keep.join('\n')}\n` : '');
    fs.renameSync(tmp, file);   // never rewritten in place: a crash here leaves the old file whole
  }
  if (foreign) warnings.push(`resume file ${file}: ${foreign} recorded trial${foreign > 1 ? 's were' : ' was'} for a different model, digest or seed and ${foreign > 1 ? 'are' : 'is'} not reused`);
  const redone = stale.scenario + stale.code + stale.unrecorded;
  if (redone) {
    const why = [stale.scenario && `${stale.scenario} for a scenario that changed since`, stale.code && `${stale.code} recorded on another commit or working tree`, stale.unrecorded && `${stale.unrecorded} with no fingerprint (an older run)`].filter(Boolean).join(', ');
    warnings.push(`resume file ${file}: ${redone} recorded trial${redone > 1 ? 's' : ''} not reused and redone: ${why}`);
  }
  return { done, warnings };
}

// true when the file is missing, empty or ends with a newline
function endsWithNewline(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return true; }
  try {
    const size = fs.fstatSync(fd).size;
    if (!size) return true;
    const b = Buffer.alloc(1);
    fs.readSync(fd, b, 0, 1, size - 1);
    return b[0] === 10;
  } finally { fs.closeSync(fd); }
}

function appendResume(file, { id, trial, model, digest, seed, fp, result, trace }) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const t = compactTrace(trace);
  if (!endsWithNewline(file)) fs.appendFileSync(file, '\n');
  fs.appendFileSync(file, `${JSON.stringify({ id, trial, model, digest, seed, fp, result, ...(t ? { trace: t } : {}) })}\n`);
}

module.exports = { readResume, appendResume, compactTrace, keyOf };
