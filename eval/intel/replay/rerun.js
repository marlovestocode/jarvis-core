'use strict';
// The re-run half of the replay follow-up (F2): the owner's flagged real turns (./offline.js) are put to TODAY's JARVIS again, on the real local model, with the owner's chat up to each turn as
// its history and the tools answered from the recording, so a turn that failed because of something fixed since shows up as fixed. PRIVATE DATA: this module reads chat text, runs it through the
// local model and must never print it. It uses the live safety rules of ../live/run.js (a local host, a pinned model, a 120 s turn timeout, resume by fingerprint, Ctrl-C between trials).
// The GPU is in use for the whole run, so run it when nothing else needs the model.
//   runRerun({ dir, outDir, from, trials = 1, host, model, fetch, providerFactory, gitState, signal, onProgress, onWarning, turnTimeoutMs, harnessOptions }) -> RerunReport
//   dir           the history folder (./history.js); the turns come from it, never from an out file: `from` names the turns (chatId and index) and carries no tool arguments
//   from          offline.json or flagged.jsonl of the offline pass (offline.json names the flagged.jsonl next to it)
//   outDir        files are written there: rerun.json (the report), rerun.md, rerun.jsonl (one line per trial, the outcome of each turn: ids, outcome, flags, cause, never chat text) and
//                 rerun-resume.jsonl. It may not lie inside the history folder
//   trials        runs per turn, default 1; every count below counts trials
//   providerFactory, harnessOptions   test seams (the default pins the Ollama provider; harnessOptions go to createHarness after the replay's own options, e.g. extraTools)
// One synthetic scenario per flagged turn (suite `replay`, tier live, one user step with the real owner text, no expectations) runs with `seedHistory` (the owner's chat before the turn) and
// `playback` (./playback.js: the recorded tools, matched by name and arguments). The new reply is judged by flagTurn WITHOUT the next turns, so only the guard and tool flags can be raised.
// Outcome of a trial:
//   unreplayable   the model called a tool the recording has no answer for (the fixture never invents a result): the turn cannot be judged
//   stillFails     the new reply raises a guard flag (guard-unbacked, guard-figures), tool-error-unhandled, error or stopped
//   unjudged       the offline flags were only correction and/or repeat and the new reply raises none: without the owner's next words nobody can tell if it is better
//   nowPasses      any other turn whose new reply raises no flag
// guardCaught: a trial whose final reply raised no flag (nowPasses or unjudged) but whose DRAFT did: the model's own last word (trace preGuardReply, ../harness/run.js) raises a flag when judged the
// same way, and today's reply guard replaced it. The owner would now get a clean reply, so the outcome stays as it is, but the model still invents: guardCaught counts those trials ON TOP of the
// outcome counts (it is not an outcome), at the top level and inside memoryDependent, and the trial's line in rerun.jsonl carries guardCaught: true.
// A reply that is blank (or a turn that left no record) with no flag and no skill is NOT a pass: it is stillFails, flag no-reply, cause other. A silent skill reply is not counted as a failure.
// RerunReport (counts only): { total, stillFails, nowPasses, unreplayable, unjudged, guardCaught, memoryDependent: { stillFails, nowPasses, unreplayable, unjudged, guardCaught }, byCause, byCauseTurns, missing, trials,
//   complete, stopped, resumed, warnings, files? }. byCause counts TRIALS; byCauseTurns counts distinct TURNS that still fail in at least one trial (by the most common cause of their failing trials): the summary reads that one. A turn whose reply used memory (memoryDependent) is counted under `memoryDependent` ONLY, because a re-run without that memory cannot judge it
// fairly; the top-level counts and byCause (the cause of the still-failing trials, as ./flags.js names them) are for the other turns. total counts every trial that has an outcome.
// missing = flagged turns that could not be found in the history any more (the chat is gone, changed, or excluded for another speaker). complete = every trial of every found turn has an outcome.
// A trial that ended in an error (a timeout, Ollama gone, a harness crash) has no outcome, is not saved and is redone by a rerun; 3 infrastructure errors in a row stop the run.
const fs = require('node:fs');
const path = require('node:path');
const { createHarness } = require('../harness');
const { OLLAMA } = require('../../../src/core/net/services');
const { DEFAULTS } = require('../../../src/core/config');
const { preflight } = require('../live/preflight');
const { ollamaFactory } = require('../live/pin');
const { readResume, appendResume, keyOf } = require('../live/resume');
const { gitState: readGitState, fingerprint } = require('../live/fingerprint');
const { stopMessage, isInfra, infraError, INFRA, TURN_TIMEOUT_MS, MAX_INFRA_STREAK } = require('../live/run');
const { CAUSES } = require('../diagnose/causes');
const { readHistory, ownerTurns } = require('./history');
const { flagTurn } = require('./flags');
const { createPlayback } = require('./playback');
const { inside } = require('./offline');

const SEED = 1;
const OUTCOMES = ['stillFails', 'nowPasses', 'unreplayable', 'unjudged'];
const OFFLINE_ONLY = new Set(['correction', 'repeat']);   // flags that only the owner's next words can settle

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// The flagged turns of the offline pass: [{ chatId, index, flags }]. Errors name the path, never a line of the file.
function readFlagged(from) {
  const file = String(from).endsWith('.jsonl') ? String(from) : path.join(path.dirname(String(from)), 'flagged.jsonl');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Error(`cannot read the flagged turns at ${file}: run replay --offline first, or pass --from`); }
  const seen = new Set(), out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e = null;
    try { e = JSON.parse(line); } catch { /* an interrupted write: the turn is not re-run */ }
    if (!isObject(e) || typeof e.chatId !== 'string' || !Number.isInteger(e.index)) continue;
    const id = `${e.chatId}:${e.index}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ chatId: e.chatId, index: e.index, flags: Array.isArray(e.flags) ? e.flags.filter(f => typeof f === 'string') : [] });
  }
  return out;
}

// the messages before the index-th user message of a chat (index counts user messages, as ownerTurns does)
function priorMessages(chat, index) {
  let seen = -1;
  for (let i = 0; i < chat.messages.length; i++) {
    if (chat.messages[i].role === 'user' && ++seen === index) return chat.messages.slice(0, i);
  }
  return null;
}

// the turns to re-run, found in the history: [{ id, chatId, index, user, turn, prior, flags }] and how many flagged turns were not found
function findTurns(flagged, dir) {
  const { chats } = readHistory(dir);
  const byChat = new Map(chats.map(c => [c.id, { chat: c, turns: new Map(ownerTurns(c).map(t => [t.index, t])) }]));
  const turns = [];
  let missing = 0;
  for (const f of flagged) {
    const entry = byChat.get(f.chatId);
    const turn = entry?.turns.get(f.index);
    const prior = turn ? priorMessages(entry.chat, f.index) : null;
    if (!turn || !prior) { missing++; continue; }
    turns.push({ id: `replay:${f.chatId}:${f.index}`, chatId: f.chatId, index: f.index, user: turn.user, turn, prior, flags: f.flags });
  }
  return { turns, missing };
}

const scenarioOf = t => ({ id: `replay.${t.chatId}.${t.index}`.toLowerCase().replace(/[^a-z0-9.-]/g, '-'), suite: 'replay', title: 'replay of one owner turn', tiers: ['live'], tags: [], steps: [{ kind: 'user', text: t.user }] });

// What the new run of a turn says: the outcome, the flags of the new reply and its cause. No chat text.
function classify(t, trace) {
  const run = trace.turns[0];
  const turn = {
    chatId: t.chatId, index: t.index, user: t.user, reply: String(run?.reply ?? ''),
    tools: (run?.toolRuns || []).map(r => ({ name: r.name, args: r.args, text: String(r.text ?? ''), ok: r.ok === true })),
    memoryDependent: t.turn.memoryDependent, error: !!run?.result?.error, stopped: !!run?.result?.stopped, skill: !!run?.result?.skill,
  };
  let { flags, cause } = flagTurn(turn);   // no next turns: only the guard and tool flags (and error, stopped) can be raised
  // no reply at all is not a pass: the model can still answer nothing after the policy's one retry, and a missing turn is a run that did not happen. Only a skill's silent reply (a media command,
  // say: the original or today's) is a legitimate empty one.
  const silentSkill = turn.skill || (t.turn.skill && !String(t.turn.reply).trim());
  if (!flags.length && !turn.reply.trim() && !silentSkill) { flags = ['no-reply']; cause = 'other'; }
  let outcome;
  if ((trace.unreplayable || []).length) outcome = 'unreplayable';
  else if (flags.length) outcome = 'stillFails';
  else if (t.flags.length && t.flags.every(f => OFFLINE_ONLY.has(f))) outcome = 'unjudged';
  else outcome = 'nowPasses';
  // the draft the guard replaced, judged like a reply: a flag it raises that the final reply does not
  const draft = typeof run?.preGuardReply === 'string' ? flagTurn({ ...turn, reply: run.preGuardReply }).flags : [];
  const guardCaught = (outcome === 'nowPasses' || outcome === 'unjudged') && draft.some(f => !flags.includes(f));
  return { status: outcome, chatId: t.chatId, index: t.index, flags, cause: outcome === 'stillFails' ? cause : null, memoryDependent: t.turn.memoryDependent, guardCaught };
}

const count = (records, outcome) => records.filter(r => r.status === outcome).length;
function summarizeRecords(records) {
  const plain = records.filter(r => !r.memoryDependent), memory = records.filter(r => r.memoryDependent);
  const byCause = {}, byCauseTurns = {};
  for (const c of CAUSES) { const n = plain.filter(r => r.status === 'stillFails' && r.cause === c.id).length; if (n) byCause[c.id] = n; }
  // the same, in distinct TURNS: a turn counts once if it still fails in any trial, under the most common cause of its failing trials (a tie going to the earlier of CAUSES)
  const failing = new Map();
  for (const r of plain.filter(x => x.status === 'stillFails')) { const k = `${r.chatId}:${r.index}`; if (!failing.has(k)) failing.set(k, new Map()); const m = failing.get(k); m.set(r.cause, (m.get(r.cause) || 0) + 1); }
  const order = new Map(CAUSES.map((c, i) => [c.id, i]));
  for (const m of failing.values()) { const [cause] = [...m.entries()].sort((a, b) => b[1] - a[1] || (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99))[0]; byCauseTurns[cause] = (byCauseTurns[cause] || 0) + 1; }
  return {
    total: records.length,
    ...Object.fromEntries(OUTCOMES.map(o => [o, count(plain, o)])),
    guardCaught: plain.filter(r => r.guardCaught).length,
    memoryDependent: { ...Object.fromEntries(OUTCOMES.map(o => [o, count(memory, o)])), guardCaught: memory.filter(r => r.guardCaught).length },
    byCause, byCauseTurns,
  };
}

function toRerunMarkdown(r) {
  const row = (name, n) => `| ${name} | ${n} |`;
  return `# Replay, re-run on today's JARVIS (F2)

Counts only. The outcome of each turn is in rerun.jsonl, next to this file. ${r.complete ? 'Complete.' : `NOT complete${r.stopped ? `: ${r.stopped}` : ''}: run the same command again to resume.`}
${r.trials} trial${r.trials === 1 ? '' : 's'} per turn; every number counts trials.

| outcome (turns whose reply used no memory) | trials |
|---|---|
${row('still fails', r.stillFails)}
${row('now passes', r.nowPasses)}
${row('unreplayable (the model called a tool the recording lacks)', r.unreplayable)}
${row('unjudged (flagged only by the owner\'s next words, which a re-run does not have)', r.unjudged)}
${row('guard caught (counted above too: the model made a flagged draft, today\'s guard replaced it)', r.guardCaught)}

| outcome (turns whose reply used memory: not judged fairly) | trials |
|---|---|
${[...OUTCOMES, 'guardCaught'].map(o => row(o, r.memoryDependent[o])).join('\n')}

| | |
|---|---|
${row('trials with an outcome', r.total)}
${row('flagged turns no longer in the history', r.missing)}

## Still failing, by cause

| cause | trials | turns (still failing in any trial) |
|---|---|---|
${Object.entries(r.byCause).map(([k, n]) => `| ${k} | ${n} | ${r.byCauseTurns?.[k] ?? 0} |`).join('\n') || '| none | 0 | 0 |'}
`;
}

function writeRerun(report, records, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = { json: path.join(outDir, 'rerun.json'), md: path.join(outDir, 'rerun.md'), jsonl: path.join(outDir, 'rerun.jsonl') };
  fs.writeFileSync(files.json, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(files.md, toRerunMarkdown(report));
  fs.writeFileSync(files.jsonl, records.map(r => `${JSON.stringify({ chatId: r.chatId, index: r.index, trial: r.trial, outcome: r.status, flags: r.flags, cause: r.cause, memoryDependent: r.memoryDependent, ...(r.guardCaught ? { guardCaught: true } : {}) })}\n`).join(''));
  return files;
}

async function runRerun({
  dir, outDir, from, trials = 1, host = OLLAMA, model: modelArg, fetch: fetchImpl, providerFactory, gitState, signal, onProgress, onWarning, turnTimeoutMs = TURN_TIMEOUT_MS, harnessOptions = {},
} = {}) {
  if (!dir || !outDir || !from) throw new TypeError('runRerun needs dir, outDir and from');
  if (inside(outDir, dir)) throw new Error('the out dir is inside the history directory: pick another --out');
  const { turns, missing } = findTurns(readFlagged(from), dir);
  const model = modelArg || DEFAULTS.ollama.model;
  const head = { missing, trials, stopped: null, resumed: 0, warnings: [] };
  const empty = { ...summarizeRecords([]), ...head, complete: true };
  if (!turns.length) return empty;   // nothing to re-run: no preflight, no network

  // ---- the run: preflight, resume, then the turns ----
  const realFetch = fetchImpl || globalThis.fetch.bind(globalThis);   // captured now: the harness swaps globalThis.fetch for every run
  const pre = await preflight({ host, model, fetch: realFetch });
  if (!pre.ok) throw new Error(pre.error);
  const warnings = [...pre.warnings];
  const warn = text => { warnings.push(text); try { onWarning?.(text); } catch { /* a progress sink must not stop the run */ } };
  pre.warnings.forEach(w => { try { onWarning?.(w); } catch { /* same */ } });

  const state = gitState || readGitState();
  const file = path.join(outDir, 'rerun-resume.jsonl');
  // the fingerprint is a hash of the turn's content (the owner's text, its recorded tools and the chat before it) and of the code under test: nothing of it is readable
  const prints = new Map(turns.map(t => [t.id, fingerprint({ user: t.user, tools: t.turn.tools, prior: t.prior }, state)]));
  const { done, warnings: resumeWarnings } = readResume(file, { model: pre.model, digest: pre.digest, seed: SEED, fingerprints: id => prints.get(id) });
  resumeWarnings.forEach(warn);
  const factory = providerFactory || ollamaFactory({ host, model: pre.model, digest: pre.digest, fetch: realFetch });

  const records = [];
  const total = turns.length * trials;
  let finished = 0, resumed = 0, halted = false, stopReason = null, streak = 0, incomplete = false;
  for (const t of turns) {
    for (let trial = 0; trial < trials; trial++) {
      const prior = done.get(keyOf(t.id, trial));
      if (prior) { records.push({ ...prior.result, trial }); finished++; resumed++; continue; }
      if (halted || signal?.aborted) { halted = true; incomplete = true; continue; }
      let record = null, error = null;
      try {
        const harness = createHarness({ tier: 'live', providerFactory: factory, seed: SEED, modelTimeoutMs: turnTimeoutMs, seedHistory: t.prior, playback: createPlayback(t.turn.tools), ...harnessOptions });
        const { trace } = await harness.run(scenarioOf(t), { trial });
        error = trace.error ? 'the harness could not finish the run' : infraError(trace);
        if (!error) record = classify(t, trace);
      } catch { error = 'the harness could not finish the run'; }
      finished++;
      if (record) {
        appendResume(file, { id: t.id, trial, model: pre.model, digest: pre.digest, seed: SEED, fp: prints.get(t.id), result: record });
        records.push({ ...record, trial });
        streak = 0;
      } else {
        incomplete = true;   // an error is not saved: a rerun redoes the trial
        if (isInfra({ status: 'error', error })) streak++;
        if (streak >= MAX_INFRA_STREAK) { stopReason = stopMessage(streak, String(error).match(INFRA)?.[0] ?? 'an error'); warn(stopReason); halted = true; }
      }
      try { onProgress?.({ done: finished, total, outcome: record ? record.status : 'error' }); } catch { /* a progress sink must not stop the run */ }
    }
  }

  const report = { ...summarizeRecords(records), ...head, complete: !incomplete, stopped: stopReason, resumed, warnings };
  report.files = writeRerun(report, records, outDir);   // set after the write: the paths are not in the file itself
  return report;
}

module.exports = { runRerun, readFlagged, toRerunMarkdown };
