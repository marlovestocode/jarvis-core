'use strict';
// Persistent task runner: plans become stored tasks and run step by step through the injected tools.run.
// Every step is saved as `running` before its tool is called and as `done`/`failed` after (write-ahead),
// so a crash leaves an accurate record. Report text is built only from stored step records.
// A task runs detached: start/resume/replan return at once, the run has its own AbortController (control() aborts the running
// step), and the end is announced through the proactive engine. Each tool call carries a step key taskId:stepId:attempt that the
// action journal (tools/ledger.js) uses so a step never runs twice; a write that timed out is unknown and asks before it reruns.
// A phone_ask step (tools/tasks.js) parks the task in awaiting_phone until the owner answers on the phone (answerPhone/declinePhone).
// A code or a location he sends is kept in memory only: the file holds a redacted line, and $ref reads the real value from memory.
/** @typedef {import('../types/tasks').Task} Task */
/** @typedef {import('../types/tasks').Step} Step */
/** @typedef {import('../types/tasks').StepInput} StepInput */
/** @typedef {import('../types/tasks').TaskRunResult} TaskRunResult */
/** @typedef {import('../types/tools').ToolTurn} ToolTurn */
/** @typedef {{ turn?: ToolTurn, signal?: AbortSignal }} RunOpts */
const { validatePlan, resolveRefs, check } = require('./plan');
const { NEEDS_OK, NEEDS_PHONE } = require('../brain/guard');
const { fingerprint } = require('../pc/confirm');
const { isReadOnly } = require('./effects');
const { speakerReason } = require('../tools/speaker');
const { setStatus } = require('./status');
const { headerOf } = require('./store');

const { NO_RETRY } = require('../tools/recover');
const { createLedger } = require('../tools/ledger');
const LINE_CAP = 160;
const MAX_REPLANS = 2;
const SAY_CAP = 220;
const FINISHED = ['done', 'cancelled', 'failed'];
const PHONE_KINDS = ['code', 'photo', 'location', 'ok'];
const CODE_TTL_MS = 10 * 60000;   // a texted code goes stale fast
const ASK_TTL_MS = 30 * 60000;    // a photo, a location or an OK
const SECRET_MS = 30 * 60000;     // how long a code or a location stays in memory after he sent it
const CODE_RE = /^[A-Za-z0-9-]{3,10}$/;
/** @param {{ status: string }} t */
const isFinished = t => FINISHED.includes(t.status);
// A failed task can still be replanned or cancelled; only done and cancelled are closed.
/** @param {{ status: string }} t */
const isClosed = t => t.status === 'done' || t.status === 'cancelled';
/** @param {Step} s */
const settled = s => s.status === 'done' || s.status === 'skipped';

/** @param {unknown} s @param {number} [n] */
const clip = (s, n = LINE_CAP) => {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 3) + '...' : one;
};
/** @param {number} ms */
const sleep = ms => (ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve());

// Results of finished steps keyed by step id, the only source refs may read from. A step whose answer is held in memory
// (a code or a location from the phone) reads it through held; once it is gone the step has no result to reference.
/** @param {Task} task @param {(task: Task, s: Step) => string | undefined} [held] @returns {Map<string, string>} */
function doneResults(task, held = () => undefined) {
  const m = new Map();
  for (const s of task.steps) {
    if (s.status !== 'done' || !s.result) continue;
    if (!s.secret) m.set(s.id, s.result.text);
    else { const v = held(task, s); if (v !== undefined) m.set(s.id, v); }
  }
  return m;
}

// What the phone is asked for, in the runner's own words (the model's why is never part of it).
/** @param {Step['phone']} p */
function kindWords(p) {
  if (p?.kind === 'code') return 'the code texted to you';
  if (p?.kind === 'photo') return p.of ? `a photo of ${clip(p.of, 60)}` : 'a photo';
  if (p?.kind === 'location') return 'where you are';
  return 'your OK for the next step';
}

// The parts of a run's turn that decide which tools later steps may use, kept on the request so an answer runs them the same way.
/** @param {ToolTurn | undefined} turn */
function runAsOf(turn) {
  if (!turn || typeof turn !== 'object') return {};
  /** @type {Record<string, any>} */
  const o = {};
  for (const k of ['source', 'speaker', 'channel', 'readOutside', 'tainted', 'person']) if (turn[k] !== undefined) o[k] = turn[k];
  return o;
}

/** @param {Step} s */
function stepLine(s) {
  const mark = s.status === 'done' ? clip(s.result?.text) : s.status === 'pending' && s.phone ? 'waiting for your phone' : s.status;
  return `${s.id} ${s.tool}: ${mark}`;
}

/** @param {Task} task */
function describe(task) {
  const done = task.steps.filter(s => s.status === 'done').length;
  return `Task ${task.id} "${task.title}" is ${task.status} (${done}/${task.steps.length} steps done).\n${task.steps.map(stepLine).join('\n')}`;
}

/** @param {Task} task */
function reportDone(task) {
  const n = task.steps.length;
  const done = task.steps.filter(s => s.status === 'done').length;
  return `Done: ${done}/${n} steps\n${task.steps.map(stepLine).join('\n')}`;
}

/** @param {Task} task @param {Step} step @param {string} why */
function reportFailed(task, step, why) {
  const completed = task.steps.filter(s => s.status === 'done');
  const head = `Task ${task.id} "${task.title}" stopped at ${step.id} (${step.tool}): ${why}`;
  const lines = completed.length ? `Completed: ${completed.map(stepLine).join('; ')}` : 'No steps completed.';
  return `${head}\n${lines}\nUse task_control with action replan to fix the remaining steps, or cancel to drop the task.`;
}

/**
 * @param {import('../types/tasks').TaskRunnerOptions} opts
 * @returns {import('../types/tasks').TaskRunner}
 */
function createTaskRunner({ store, tools, bus, riskOf = () => undefined, confirmPending = () => null, onCancel = null, now = Date.now, log = () => {}, retryDelayMs = 0, canRetry = null, ledger = null, proactive = null, phoneNotify = null, detach, strict }) {
  // ledger and proactive may be an object or a getter (main.js builds them after the runner); none passed: the run still works
  /** @param {any} x */
  const dep = x => (typeof x === 'function' ? x() : x) || null;
  /** @type {any} */
  let ownLedger = null;
  // no ledger passed (main.js passes the shared one): a private one, so a step still never runs twice
  const ledgerOf = () => dep(ledger) || (ownLedger ||= createLedger({ now }));
  /** @param {Task} task @param {import('../types/tasks').TaskStatus} to @param {string} [why] */
  const set = (task, to, why) => setStatus(task, to, why, { strict, log });
  /** @param {'task' | 'tool'} type @param {any} payload */
  const emit = (type, payload) => { try { bus?.emit(type, payload); } catch { /* observers must not break a run */ } };
  /** @param {Task} task @param {Step} step */
  const toolId = (task, step) => `${task.id}:${step.id}`;

  /** @param {Task} task @returns {string | null} the refusal text when the save failed */
  function persist(task) {
    try { store.save(task); return null; } catch (err) {
      log(`task ${task.id} save failed: ${err.message}`);
      return `Task ${task.id} stopped: could not save progress (${err.message}). No further steps were run.`;
    }
  }

  // One tool call with at most one retry for transient errors.
  // Every call has its own journal key: step.calls counts them across runs, and runSteps counts the first one before it saves.
  /** @param {Task} task @param {Step} step */
  const stepKey = (task, step) => `${task.id}:${step.id}:${step.calls}`;
  // The journal's session: the chat that started the task, or the task's own when a guest or unsure voice did.
  /** @param {Task} task @param {ToolTurn} [turn] */
  const journalSession = (task, turn) => (!turn?.speaker && task.origin?.sessionId) || `task:${task.id}`;

  /** @param {Task} task @param {Step} step @param {any} args @param {{ signal?: AbortSignal, turn?: ToolTurn }} base @param {AbortSignal} [signal] @returns {Promise<import('../types/tools').ToolResult>} */
  async function callWithRetry(task, step, args, base, signal) {
    let result;
    step.attempts = 0;
    step.result = null;
    while (step.attempts < 2) {
      step.attempts++;
      if (step.attempts > 1) step.calls = (step.calls || 0) + 1;
      const ctx = { ...base, sessionId: journalSession(task, base.turn), ledger: ledgerOf(), turnId: task.id, stepKey: stepKey(task, step) };
      try { result = await tools.run(step.tool, args, ctx); } catch (err) { result = { ok: false, text: String(err?.message || err) }; }
      if (result?.ok || result?.unknown || (canRetry && !canRetry(step.tool)) || NO_RETRY.test(String(result?.text ?? '')) || signal?.aborted || step.attempts >= 2) break;
      await sleep(retryDelayMs);
    }
    return result || { ok: false, text: 'tool returned nothing' };
  }

  // Marks the step and the task failed; returns the run outcome.
  /** @param {Task} task @param {Step} step @param {string} why @returns {TaskRunResult} */
  function fail(task, step, why) {
    step.status = 'failed';
    set(task, 'failed', 'step failed');
    const err = persist(task);
    if (!err) emit('task', { id: task.id, step: step.id, status: 'failed' });
    return { ok: false, text: err || reportFailed(task, step, why), task };
  }

  /** @type {Set<string>} */
  const inFlight = new Set();
  /** @type {Map<string, 'paused' | 'cancelled'>} */
  const stops = new Map();   // id → 'paused' | 'cancelled', requested while the task is running
  /** @type {Map<string, AbortController>} */
  const aborts = new Map();  // id → the running task's own controller: control() aborts the step in flight
  /** @type {Map<string, Promise<TaskRunResult>>} */
  const runs = new Map();
  /** @type {Map<string, { text: string, until: number }>} */
  const secrets = new Map();   // taskId:stepId → a code or a location from the phone; never written to the store

  /** @param {Task} task @param {Step} s */
  function held(task, s) {
    const k = toolId(task, s), e = secrets.get(k);
    if (e && now() > e.until) { secrets.delete(k); return undefined; }
    return e?.text;
  }
  /** @param {string} id */
  const dropSecrets = id => { for (const k of secrets.keys()) if (k.startsWith(`${id}:`)) secrets.delete(k); };
  // the first earlier step these args refer to whose phone answer is no longer in memory
  /** @param {Task} task @param {unknown} args @returns {string | null} */
  function lostSecret(task, args) {
    /** @type {string | null} */
    let lost = null;
    /** @param {any} v */
    const walk = v => {
      if (lost || !v || typeof v !== 'object') return;
      if (typeof v.$ref === 'string') {
        const s = task.steps.find(x => x.id === v.$ref);
        if (s?.status === 'done' && s.secret && held(task, s) === undefined) lost = s.id;
        return;
      }
      for (const x of Object.values(v)) walk(x);
    };
    walk(args);
    return lost;
  }

  // An inline run follows the caller's signal; a detached one does not, so a finished turn cannot cancel the task.
  /** @param {AbortSignal | undefined} signal @param {AbortController} ac */
  function link(signal, ac) {
    if (!signal) return () => {};
    const on = () => ac.abort(signal.reason);
    if (signal.aborted) on(); else signal.addEventListener('abort', on, { once: true });
    return () => signal.removeEventListener('abort', on);
  }

  // Runs pending steps in order under the task's own signal. Shared by start, resume and replan.
  // detached: the run goes on after the caller returns and its end is announced; inline: the caller awaits it.
  /** @param {Task} task @param {RunOpts & { detached?: boolean }} [opts] @returns {Promise<TaskRunResult>} */
  function go(task, { turn, signal, detached = false } = {}) {
    const ac = new AbortController();
    const unlink = detached ? () => {} : link(signal, ac);
    inFlight.add(task.id);
    aborts.set(task.id, ac);
    const body = async () => {
      if (detached) await null;   // the caller returns before the first step starts
      /** @type {TaskRunResult} */
      let res;
      try { res = await runSteps(task, { turn, signal: ac.signal }); } catch (err) {
        if (!detached) throw err;
        res = crashed(task, err);
      } finally { inFlight.delete(task.id); aborts.delete(task.id); stops.delete(task.id); unlink(); }
      if (isFinished(task)) dropSecrets(task.id);
      if (detached) tell(task, res);
      return res;
    };
    const p = body();
    runs.set(task.id, p);
    const drop = () => { if (runs.get(task.id) === p) runs.delete(task.id); };
    p.then(drop, drop);
    return p;
  }
  /** @param {Task} task @param {RunOpts} [opts] */
  const execute = (task, opts = {}) => go(task, opts);

  // A run that threw (a bug, a full disk): pause it so it can be resumed, and say so.
  /** @param {Task} task @param {any} err @returns {TaskRunResult} */
  function crashed(task, err) {
    log(`task ${task.id} run crashed: ${err?.stack || err}`);
    try { if (task.status === 'running') { set(task, 'paused', 'crash'); persist(task); } } catch { /* already logged */ }
    return { ok: false, text: `Task ${task.id} stopped unexpectedly: ${err?.message || err}.`, task };
  }

  // What the user hears when a detached run stops, or null when they asked for the stop themselves.
  /** @param {Task} task @param {TaskRunResult} res @returns {{ text: string, ask?: boolean } | null} */
  function announcement(task, res) {
    const name = `"${task.title}"`;
    const text = String(res.text ?? '');
    if (task.status === 'done') return { text: `Your task ${name} is done.` };
    if (task.status === 'cancelled') return null;
    if (task.status === 'awaiting_confirm' && text.startsWith(NEEDS_OK)) return { text: `Your task ${name} needs your yes. ${text.slice(NEEDS_OK.length)}`, ask: true };
    if (task.status === 'awaiting_phone' && text.startsWith(NEEDS_PHONE)) return { text: `Your task ${name} needs your phone: ${kindWords(task.steps.find(x => x.phone)?.phone)}.`, ask: true };
    if (task.status === 'failed') return { text: `${clip(text.split('\n')[0].replace(/^Task \S+ /, 'Your task '), SAY_CAP)} Tell me to replan it or cancel it.` };
    const unsure = task.steps.find(x => x.maybeRan === true);
    if (task.status === 'paused' && unsure) return { text: `Your task ${name} paused at ${unsure.id}: that step may already have run. Say "resume the task" and I will ask before running it again.` };
    if (task.status === 'paused' && !/could not save|stopped unexpectedly/.test(text)) return null;   // paused on request
    return { text: clip(text, SAY_CAP) };
  }

  // The proactive engine keeps its own rules: never over the user, quiet hours, one item at a time. A question for a yes goes in
  // with ask:true: the pending confirmation itself would otherwise make the engine hold it until the question has expired.
  /** @param {Task} task @param {TaskRunResult} res */
  function tell(task, res) {
    try {
      const engine = dep(proactive);
      const line = engine && announcement(task, res);
      if (!line) return;
      const step = task.steps.find(x => !settled(x));
      const again = step?.phone ? `:${step.phone.asked}` : '';   // a request asked again after it expired is a new item
      engine.push({ kind: 'task', text: line.text, key: `task:${task.id}:${step?.id ?? 'end'}:${task.status}${again}`, ...(line.ask && { ask: true }) });
    } catch (err) { log(`task ${task.id} announce failed: ${err?.message || err}`); }
  }

  /** @param {Task} task @param {RunOpts} [opts] @returns {Promise<TaskRunResult>} */
  async function runSteps(task, { turn, signal } = {}) {
    set(task, 'running', 'run');
    for (const step of task.steps) {
      if (settled(step)) continue;
      if (signal?.aborted || stops.has(task.id)) {
        set(task, stops.get(task.id) || 'paused', 'stop');
        const err = persist(task);
        if (!err) emit('task', { id: task.id, step: step.id, status: task.status });
        return { ok: false, text: err || `Task ${task.id} ${task.status} before ${step.id}. ${describe(task)}`, task };
      }
      // Results read so far may carry untrusted text into this step's args: no confirm tool from them.
      if ((turn?.tainted || task.tainted) && riskOf(step.tool) === 'confirm') return fail(task, step, turn?.tainted && speakerReason(turn) ? `${step.tool}: ${speakerReason(turn)}` : `${step.tool} needs the user's OK, and this task read untrusted content. Do that action directly with the user instead`);
      const gone = lostSecret(task, step.args);
      if (gone) return fail(task, step, `the answer step ${gone} got from the phone was kept in memory only and is gone (the PC restarted, the task was paused, or 30 minutes passed). Replan to ask the phone again`);
      const refs = resolveRefs(step.args, doneResults(task, held));
      if (!refs.ok) return fail(task, step, refs.text);

      step.status = 'running';
      step.calls = (step.calls || 0) + 1;   // the first call's journal key is saved before the call
      const saveErr = persist(task);
      if (saveErr) return { ok: false, text: saveErr, task };
      emit('task', { id: task.id, step: step.id, status: 'running' });

      emit('tool', { id: toolId(task, step), name: step.tool, phase: 'start', ok: true });
      const result = await callWithRetry(task, step, refs.args, { signal, turn }, signal);
      const text = String(result.text ?? '');
      step.result = { ok: !!result.ok, text, t: now() };
      if (result.untrusted) {
        // The orchestrator's turn is shared by reference: later steps and the rest of the turn see the taint.
        if (turn && typeof turn === 'object') turn.tainted = true;
        task.tainted = true;
      }
      // only phone_ask itself can park a task for the phone: another tool's text that starts like it is just text
      if (step.tool === 'phone_ask' && result.ok && text.startsWith(NEEDS_PHONE)) {
        emit('tool', { id: toolId(task, step), name: step.tool, phase: 'end', ok: true });
        return parkForPhone(task, step, text, turn, signal);
      }
      const awaiting = text.startsWith(NEEDS_OK);
      const verdict = awaiting ? { ok: false } : result.ok ? check(step.expect, result) : { ok: false, why: `the tool reported an error: ${clip(text, 200)}` };
      emit('tool', { id: toolId(task, step), name: step.tool, phase: 'end', ok: verdict.ok });

      delete step.asked;
      delete step.askedFor;
      delete step.askedFp;
      delete step.maybeRan;
      const lost = !awaiting && isUnknown(step, result);   // timed out on a tool that may have acted: not a clean failure
      if (awaiting || lost || (!verdict.ok && signal?.aborted)) {
        // A confirm tool only proposed its action: nothing ran, the question goes to the user as is.
        step.status = 'pending';
        if (awaiting) {
          step.asked = true;
          const p = pendingAction();
          step.askedFor = p?.summary ?? null;   // which proposal this step waits on: by fingerprint, the summary is for old files and display
          if (p) step.askedFp = fpOf(p); else delete step.askedFp;
        } else if (mayAct(step)) {   // cut off mid-call or timed out: it may have acted; resume asks before it runs again
          step.maybeRan = true;
          journalUnknown(task, step, refs.args, turn, text);
        }
        const cancelled = !awaiting && stops.get(task.id) === 'cancelled';
        set(task, awaiting ? 'awaiting_confirm' : cancelled ? 'cancelled' : 'paused', awaiting ? 'needs a yes' : lost ? 'unknown outcome' : 'stopped mid-call');
        const err = persist(task);
        if (!err) emit('task', { id: task.id, step: step.id, status: task.status });
        const msg = awaiting ? text : lost ? `Task ${task.id} paused at ${step.id} (${step.tool}): it timed out and may already have run. Say "resume the task" and I will ask before running it again, or cancel the task.` : `Task ${task.id} ${task.status} during ${step.id}${cancelled && step.maybeRan ? ' (that step may already have run)' : ''}. ${describe(task)}`;
        return { ok: false, text: err || msg, task };
      }
      if (!verdict.ok) return fail(task, step, verdict.why);

      step.status = 'done';
      const err = persist(task);
      if (err) return { ok: false, text: err, task };
      emit('task', { id: task.id, step: step.id, status: 'done' });
    }
    set(task, 'done', 'all steps done');
    const err = persist(task);
    if (!err) emit('task', { id: task.id, step: null, status: 'done' });
    return { ok: !err, text: err || reportDone(task), task };
  }

  // A phone_ask step asked: the step waits as pending with its request, the task waits on the owner, and the phone hears about it
  // (an inbox item and the content-free push ping). The answer comes through answerPhone or declinePhone.
  /** @param {Task} task @param {Step} step @param {string} text @param {ToolTurn | undefined} turn @param {AbortSignal | undefined} signal @returns {TaskRunResult} */
  function parkForPhone(task, step, text, turn, signal) {
    /** @type {any} */
    let req = null;
    try { req = JSON.parse(text.slice(NEEDS_PHONE.length)); } catch { req = null; }
    if (!req || !PHONE_KINDS.includes(req.kind) || typeof req.why !== 'string') return fail(task, step, 'phone_ask returned a request the runner cannot read');
    step.status = 'pending';
    step.result = null;
    if (signal?.aborted || stops.has(task.id)) {   // paused or cancelled while it asked: nothing goes to the phone
      set(task, stops.get(task.id) || 'paused', 'stop');
      const err = persist(task);
      if (!err) emit('task', { id: task.id, step: step.id, status: task.status });
      return { ok: false, text: err || `Task ${task.id} ${task.status} before ${step.id}. ${describe(task)}`, task };
    }
    const t0 = now();
    step.phone = {
      kind: req.kind, why: clip(req.why, 160), from: req.kind === 'code' && req.from ? clip(req.from, 40) : null, of: req.kind === 'photo' && req.of ? clip(req.of, 60) : null,
      asked: t0, expires: t0 + (req.kind === 'code' ? CODE_TTL_MS : ASK_TTL_MS), runAs: runAsOf(turn),
    };
    set(task, 'awaiting_phone', 'needs the phone');
    const err = persist(task);
    if (err) return { ok: false, text: err, task };
    emit('task', { id: task.id, step: step.id, status: 'awaiting_phone' });
    try { phoneNotify?.({ kind: 'task-phone', text: `${clip(task.title, 80)}: needs your phone` }); } catch (e) { log(`task ${task.id} phone notify failed: ${e?.message || e}`); }
    return { ok: false, text: `${NEEDS_PHONE}Task ${task.id} "${task.title}" is waiting for ${kindWords(step.phone)} on the phone. Answer it on the phone's Agent screen.`, task };
  }

  // An awaiting_phone task whose request ran out (or was lost) is paused, the request cleared and its held answers dropped.
  // Returns true when it expired just now. Resuming runs the phone_ask step again, which asks again.
  /** @param {Task | null} task */
  function expirePhone(task) {
    if (task?.status !== 'awaiting_phone' || inFlight.has(task.id)) return false;
    const step = task.steps.find(s => s.phone);
    if (step && now() <= step.phone.expires) return false;
    if (step) delete step.phone;
    dropSecrets(task.id);
    set(task, 'paused', step ? 'phone request expired' : 'phone request lost');
    if (!persist(task)) emit('task', { id: task.id, step: step?.id ?? null, status: 'paused' });
    return true;
  }

  // The call lost its outcome. The registry journals a timeout itself; a cut-off call or a tool runner without a journal does not,
  // so make sure the key has an unknown entry: a repeat of the same key is then refused.
  /** @param {Task} task @param {Step} step @param {any} args @param {ToolTurn | undefined} turn @param {string} text */
  function journalUnknown(task, step, args, turn, text) {
    try {
      const led = ledgerOf(), k = stepKey(task, step);
      if (!led.checkKey?.(k)) led.record(journalSession(task, turn), step.tool, args, { effect: 'write', ok: false, unknown: true, text, turnId: task.id, stepKey: k });
    } catch (err) { log(`task ${task.id} journal failed: ${err?.message || err}`); }
  }

  // A call whose outcome is unknown: the tool runner said so (G7), the journal holds an earlier unknown for this key,
  // or it timed out and the tool is not one that can simply run again.
  /** @param {Step} step @param {any} result */
  const isUnknown = (step, result) => !result?.ok && (result?.unknown === true || result?.ledger === 'unknown' || (result?.timedOut === true && mayAct(step) && !(canRetry && canRetry(step.tool))));

  const pendingAction = () => { try { return confirmPending() || null; } catch { return null; } };
  // A step that may change something: not read-only, and not a confirm tool (which only proposes).
  /** @param {Step} step */
  const mayAct = step => !isReadOnly(step.tool) && riskOf(step.tool) !== 'confirm';
  /** @param {{ tool: string, args?: unknown }} a */
  const fpOf = a => fingerprint(a.tool, a.args);
  // Same proposal: by fingerprint (tool + args). A step saved before fingerprints, or a caller without one, falls back to the summary.
  /** @param {Step} step @param {string} tool @param {string} [summary] @param {string} [fp] */
  function sameProposal(step, tool, summary, fp) {
    if (!step.asked || step.tool !== tool) return false;
    if (step.askedFp && fp) return step.askedFp === fp;
    return (step.askedFor ?? null) === (summary ?? null);
  }
  // A task that read untrusted content keeps that taint in every later turn that runs it.
  /** @param {ToolTurn | undefined} turn @param {Task} task @returns {ToolTurn} */
  function runTurn(turn, task) {
    /** @type {ToolTurn} */
    const t = turn && typeof turn === 'object' ? turn : {};
    if (task.tainted) t.tainted = true;
    return t;
  }

  /** @param {unknown} steps @param {ToolTurn} [turn] */
  const validate = (steps, turn) => validatePlan(steps, { resolves: n => tools.resolves(n), riskOf, tainted: !!turn?.tainted, speaker: turn?.speaker });

  // An awaiting_confirm task stays so only while confirm still holds its step's action; otherwise
  // the question was answered elsewhere, timed out or dropped, and the task is paused.
  /** @param {Task | null} task */
  function reconcile(task) {
    if (task?.status === 'awaiting_phone') { expirePhone(task); return task; }
    if (task?.status !== 'awaiting_confirm') return task;
    const p = pendingAction();
    const asked = task.steps.find(s => s.asked);
    if (asked && p && sameProposal(asked, p.tool, p.summary, fpOf(p))) return task;
    set(task, 'paused', 'question lost');
    persist(task);
    return task;
  }

  // T6: the store's header index, newest first, so the per-turn readers do not parse every task file.
  /** @returns {import('../types/tasks').TaskHeader[]} */
  function heads() {
    try { return store.headers ? store.headers() : store.list().map(t => store.get(t.id)).filter(Boolean).map(headerOf); } catch (err) {
      log(`task list failed: ${err.message}`);
      return [];
    }
  }
  // The status a task has once a stale question is cleared: only an awaiting task needs its file.
  /** @param {import('../types/tasks').TaskHeader} h */
  const liveStatus = h => (h.status === 'awaiting_confirm' || h.status === 'awaiting_phone' ? reconcile(store.get(h.id))?.status ?? h.status : h.status);

  // Only one task may wait on the user's answer at a time: a yes, or an answer on the phone.
  /** @param {string} [exceptId] */
  function blocker(exceptId) {
    for (const t of heads()) {
      if (t.id === exceptId) continue;
      const s = liveStatus(t);
      if (s === 'awaiting_confirm') return `Task ${t.id} "${t.title}" is waiting for your answer. Answer it or cancel that task first.`;
      if (s === 'awaiting_phone') return `Task ${t.id} "${t.title}" is waiting for your answer on the phone. Answer it there or cancel that task first.`;
    }
    return null;
  }

  /** @param {{ title?: string, steps?: unknown, turn?: ToolTurn, sessionId?: string, signal?: AbortSignal, hold?: boolean }} [o] @returns {Promise<TaskRunResult>} */
  // hold: the task is saved as planned and does not run until the owner approves it (a plan made in a phone chat: the phone's
  // agent screen shows the checklist with an Approve button). resume() from a tainted turn refuses a held task, so the model
  // cannot approve its own plan; only resume(id, { approved: true }) from the approve route, or the owner's own resume, runs it.
  async function start({ title, steps, turn, sessionId, signal, hold = false } = {}) {
    const plan = validate(steps, turn);
    if (!plan.ok) return { ok: false, text: plan.text };
    if (signal?.aborted) return { ok: false, text: 'Not started: the turn was stopped.' };
    const busy = blocker();
    if (busy) return { ok: false, text: busy };
    let task;
    try {
      task = store.create({ title: String(title || 'Untitled task').slice(0, 120), steps: plan.steps, origin: { source: turn?.source ?? null, ...(sessionId ? { sessionId } : {}) } });
    } catch (err) {
      return { ok: false, text: String(err?.message || err) };
    }
    // planned in a tainted turn (outside text, or a guest or unsure voice): the task keeps the taint when the owner resumes it later
    if (turn?.tainted || hold) {
      if (turn?.tainted) task.tainted = true;
      if (hold) task.hold = true;
      const err = persist(task);
      if (err) return { ok: false, text: err, task };
    }
    if (hold) {
      emit('task', { id: task.id, step: null, status: task.status });
      return { ok: true, text: `Planned task ${task.id}: ${task.title} (${task.steps.length} steps). It is waiting on the phone for the owner to approve it; nothing has run yet.`, task };
    }
    return begin(task, { turn, signal }, `Started task ${task.id}: ${task.title}.`);
  }

  // Detached: the run starts in the background and the caller hears that it began. A turn stopped before this point stops the start;
  // after it, the task has its own signal and only task_control stops it. Inline (detach: false): the caller awaits the run.
  /** @param {Task} task @param {RunOpts} o @param {string} said @returns {Promise<TaskRunResult> | TaskRunResult} */
  function begin(task, { turn, signal }, said) {
    if (!(detach ?? !!dep(proactive))) return go(task, { turn, signal });   // nobody to announce a detached end to: stay inline
    /** @type {ToolTurn | undefined} */
    const own = turn && typeof turn === 'object' ? { ...turn } : turn;   // taint and speaker of this turn, kept for the whole run
    go(task, { turn: own, detached: true });
    return { ok: true, text: `${said} I'll tell you when it's done.`, task };
  }

  // Loads a task for resume/replan; returns { task } or { refusal }.
  /** @param {string} id @returns {{ task?: Task, refusal?: string }} */
  function loadUnfinished(id) {
    const task = reconcile(store.get(id));
    if (!task) return { refusal: `No task ${id}.` };
    if (task.status === 'done' || task.status === 'cancelled') return { refusal: `Task ${id} is already ${task.status}.`, task };
    if (inFlight.has(id)) return { refusal: `Task ${id} is already running.`, task };
    if (task.status === 'awaiting_confirm') return { refusal: `Task ${id} is waiting for your answer: say yes or no.`, task };
    if (task.status === 'awaiting_phone') return { refusal: `Task ${id} is waiting for your phone: answer it on the phone's Agent screen, or cancel the task.`, task };
    const busy = blocker(id);
    return busy ? { refusal: busy, task } : { task };
  }

  /** @param {string} id @param {RunOpts & { approved?: boolean }} [o] @returns {Promise<TaskRunResult>} */
  async function resume(id, { turn, signal, approved = false } = {}) {
    const { task, refusal } = loadUnfinished(id);
    if (refusal) return { ok: false, text: refusal };
    if (task.hold && !approved && (!turn || turn.tainted !== false)) return { ok: false, text: `Task ${id} is waiting for the owner to approve it on the phone. Only that approval starts it.` };
    if (task.status === 'failed') return { ok: false, text: `Task ${id} failed. Use task_control with action replan to fix the remaining steps, or cancel it.` };
    turn = runTurn(turn, task);
    if (turn.tainted && task.steps.some(s => !settled(s) && riskOf(s.tool) === 'confirm')) {
      return { ok: false, text: `Task ${id} has a step that needs the user's OK, and this turn or task was influenced by untrusted content. Ask the user to resume it directly.` };
    }
    // A step cut off mid-call (running after a restart, or flagged maybeRan) may have acted. The first
    // resume asks; a resume after that question is the user's explicit go-ahead and runs it.
    // Read-only and confirm steps (a confirm tool only proposes) are simply run again.
    const mid = task.steps.find(s => s.status === 'running' || (s.status === 'pending' && s.maybeRan));
    if (mid?.maybeRan === 'asked') delete mid.maybeRan;
    else if (mid && mayAct(mid)) {
      mid.status = 'pending';
      mid.maybeRan = 'asked';
      set(task, 'awaiting_confirm', 'may have run');
      const err = persist(task);
      if (err) return { ok: false, text: err };
      emit('task', { id, step: mid.id, status: 'awaiting_confirm' });
      const what = `${mid.tool} ${clip(JSON.stringify(mid.args ?? {}), 80)}`;
      return { ok: false, text: `${NEEDS_OK}Step ${mid.id} of task ${id} may already have run: ${what}. Run it again? Say "resume the task" to run it, or "cancel the task" to drop it.`, task };
    }
    if (task.hold) delete task.hold;   // approved: saved by the run's first write
    return begin(task, { turn, signal }, `Resumed task ${id}: ${task.title}.`);
  }

  /** @param {string} id @param {StepInput[]} steps @param {RunOpts} [o] @returns {Promise<TaskRunResult>} */
  async function replan(id, steps, { turn, signal } = {}) {
    const { task, refusal } = loadUnfinished(id);
    if (refusal) return { ok: false, text: refusal };
    const k = task.steps.findIndex(s => s.status === 'failed');
    if (task.status !== 'failed' || k < 0) return { ok: false, text: `Task ${id} has no failed step to replan (it is ${task.status}).` };
    if ((task.replans || 0) >= MAX_REPLANS) return { ok: false, text: `Task ${id} was already replanned ${MAX_REPLANS} times. Cancel it and start a new task.` };
    if (!Array.isArray(steps) || !steps.length) return { ok: false, text: 'Replan needs at least one step.' };
    turn = runTurn(turn, task);
    const kept = task.steps.slice(0, k);
    // Kept steps are settled, so only the new ones are held to the taint rule.
    const plan = validate([...kept.map(s => ({ tool: s.tool, args: s.args, expect: s.expect, label: s.label })), ...steps], {});
    if (!plan.ok) return { ok: false, text: plan.text };
    const risky = turn.tainted ? plan.steps.slice(k).find(s => riskOf(s.tool) === 'confirm') : null;
    if (risky) return { ok: false, text: `Step ${risky.id} uses "${risky.tool}", which needs the user's OK, and this task read untrusted content. Do that action directly with the user instead.` };
    task.steps = [...kept, ...plan.steps.slice(k)];
    task.replans = (task.replans || 0) + 1;
    if (turn.tainted) task.tainted = true;   // new steps from a tainted turn: the task stays tainted (saved by the run)
    return begin(task, { turn, signal }, `Replanned task ${id}: ${task.title}. Running the new steps.`);
  }

  // Pause or cancel an unfinished task. One running in this process has its running step aborted through the task's own signal
  // (a tool that ignores the signal finishes first); the run then stops at the boundary.
  /** @param {string} id @param {'paused' | 'cancelled'} to */
  function control(id, to) {
    const task = reconcile(store.get(id));   // a stale question is not this task's: cancelling must not clear another
    if (!task) return { ok: false, text: `No task ${id}.` };
    if (to === 'paused' ? isFinished(task) : isClosed(task)) return { ok: false, text: `Task ${id} is already ${task.status}; nothing to ${to === 'paused' ? 'pause' : 'cancel'}.` };
    dropSecrets(id);   // a code or a location he sent does not outlive a pause or a cancel
    if (inFlight.has(id)) {
      stops.set(id, to);
      aborts.get(id)?.abort(Object.assign(new Error(`task ${to}`), { name: 'AbortError' }));
      return { ok: true, text: `Task ${id} is being ${to === 'paused' ? 'paused' : 'cancelled'}: the step that is running was told to stop.` };
    }
    if (to === 'paused' && task.status === 'paused') return { ok: true, text: `Task ${id} is already paused.` };
    const wasAwaiting = task.status === 'awaiting_confirm';
    for (const s of task.steps) delete s.phone;   // a phone request of a paused or cancelled task is no longer answerable
    set(task, to, 'user');
    const err = persist(task);
    if (!err) emit('task', { id, step: null, status: to });
    // A cancelled task's question must not stay answerable: a later yes would run the dropped action.
    if (to === 'cancelled' && wasAwaiting && onCancel) { try { onCancel(task); } catch (e) { log(`task ${id} onCancel failed: ${e?.message || e}`); } }
    return { ok: !err, text: err || `Task ${id} "${task.title}" ${to}.` };
  }

  // The report quotes step results: a tainted task's text taints the turn that reads it.
  /** @param {string} [id] @param {{ turn?: ToolTurn }} [o] */
  function status(id, { turn } = {}) {
    let task;
    if (id) task = store.get(id);
    else {
      const all = heads();
      const h = all.find(t => !isClosed(t)) || all[0];
      task = h && store.get(h.id);
    }
    if (!task) return { ok: false, text: id ? `No task ${id}.` : 'There are no tasks.' };
    if (task.tainted && turn && typeof turn === 'object') turn.tainted = true;
    return { ok: true, text: describe(reconcile(task)) };
  }

  // Full tasks of the ones waiting on an answer (the header index says which).
  const awaitingTasks = () => heads().filter(h => h.status === 'awaiting_confirm').map(h => store.get(h.id)).filter(Boolean);

  // Told by confirm once a proposal was answered or dropped. Matches the waiting step by tool and the
  // proposal's fingerprint, so another proposal never resolves a stale step. Returns a line for the user, or nothing.
  /** @param {Partial<import('../types/confirm').ResolvedEvent>} [r] @returns {string | undefined} */
  function onConfirmResolved({ tool, summary, fingerprint: fp, ok, text, declined, dropped } = {}) {
    const same = s => sameProposal(s, tool, summary, fp);
    const task = awaitingTasks().find(t => t.steps.some(same));
    if (!task) return undefined;
    const step = task.steps.find(same);
    delete step.asked;
    delete step.askedFor;
    delete step.askedFp;
    if (dropped) return dropStep(task, step);
    step.status = declined ? 'skipped' : ok ? 'done' : 'failed';
    if (!declined) step.result = { ok: !!ok, text: String(text ?? ''), t: now() };
    const next = task.steps.find(s => !settled(s));
    // only a yes that settles the last step finishes the task; a no leaves it paused
    set(task, step.status === 'failed' ? 'failed' : step.status === 'done' && !next ? 'done' : 'paused', 'confirm answered');
    if (persist(task)) return undefined;
    emit('task', { id: task.id, step: step.id, status: step.status });
    return step.status === 'done' && next ? `Task ${task.id} paused at ${next.id}; say "resume the task" to finish it.` : undefined;
  }

  // A newer question replaced the one this step waited on: nothing ran, so the step goes back to pending
  // and the task pauses; resuming asks again.
  /** @param {Task} task @param {Step} step */
  function dropStep(task, step) {
    step.status = 'pending';
    set(task, 'paused', 'question dropped');
    if (!persist(task)) emit('task', { id: task.id, step: step.id, status: 'paused' });
    return undefined;
  }

  // A two-stage confirm (e.g. close, then "still open, force close it?"): the yes ran the first proposal
  // and a new one is pending. The waiting step follows it, so the second answer resolves the step.
  /** @param {Partial<import('../types/confirm').ReaskedEvent>} [r] */
  function onConfirmReasked({ tool, from, summary, fingerprint: fp, fromFingerprint } = {}) {
    const same = s => sameProposal(s, tool, from, fromFingerprint);
    const task = awaitingTasks().find(t => t.steps.some(same));
    if (!task) return;
    const step = task.steps.find(same);
    step.askedFor = summary ?? null;
    if (fp) step.askedFp = fp; else delete step.askedFp;
    persist(task);
  }

  // The owner's answer from the phone (phone/server.js /api/task/answer, after his fingerprint). Checks it is the request the step
  // waits on and still fresh, settles the step and runs the rest of the task the way the run that asked would have.
  // answer: { kind, value? (code), lat?, lon? (location), image? (photo: a JPEG Buffer), description? (photo: one line about it) }
  /** @param {string} id @param {string} stepId @param {import('../types/tasks').PhoneAnswer} [answer] @returns {Promise<TaskRunResult & { accepted?: boolean, expired?: boolean }>} */
  async function answerPhone(id, stepId, answer = /** @type {any} */ ({})) {
    const task = store.get(id);
    if (!task) return { ok: false, text: `No task ${id}.` };
    if (expirePhone(task)) return { ok: false, expired: true, text: `That request expired, so task ${id} is paused. Resume it to ask the phone again.` };
    const step = task.steps.find(s => s.id === stepId);
    if (task.status !== 'awaiting_phone' || !step?.phone) return { ok: false, text: `Task ${id} is not waiting for the phone at ${stepId}.` };
    if (inFlight.has(id)) return { ok: false, text: `Task ${id} is already running.` };
    const p = step.phone;
    if (answer?.kind !== p.kind) return { ok: false, text: `Step ${stepId} asked for ${kindWords(p)}.` };
    let text = '', secret = null;
    if (p.kind === 'code') {
      const v = String(answer.value ?? '').trim();
      if (!CODE_RE.test(v)) return { ok: false, text: 'A code is 3 to 10 letters, digits or dashes.' };
      secret = v;
      text = `Code received from the phone (${v.length} ${/^\d+$/.test(v) ? 'digits' : 'characters'})`;
    } else if (p.kind === 'location') {
      const { lat, lon } = answer;
      if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { ok: false, text: 'That location is not a real place.' };
      secret = `${lat},${lon}`;
      text = 'Location received from the phone';
    } else if (p.kind === 'photo') {
      const img = answer.image;
      if (!Buffer.isBuffer(img) || img.length < 100 || img[0] !== 0xff || img[1] !== 0xd8 || img[2] !== 0xff) return { ok: false, text: 'The photo must be a JPEG.' };
      let file;
      try { file = store.saveFile(id, `${step.id}.jpg`, img); } catch (err) { return { ok: false, text: `Could not save the photo: ${err.message}` }; }
      const about = clip(answer.description, 200);
      text = about ? `${file}\nShows: ${about}` : file;
      if (about) task.tainted = true;   // a model's words about a photo are outside text
    } else text = 'Approved on the phone';
    const runAs = p.runAs;
    delete step.phone;
    step.status = 'done';
    step.result = { ok: true, text, t: now() };
    if (secret != null) { secrets.set(toolId(task, step), { text: secret, until: now() + SECRET_MS }); step.secret = true; } else delete step.secret;
    emit('task', { id, step: step.id, status: 'done' });
    const res = await begin(task, { turn: runTurn(runAs && typeof runAs === 'object' ? { ...runAs } : undefined, task) }, `Got the answer from the phone for task ${id}: ${task.title}.`);
    return { ...res, accepted: true };
  }

  // He tapped Decline on the phone: the step fails and so does the task (replan or cancel as usual). Nothing is sent.
  /** @param {string} id @param {string} stepId @returns {{ ok: boolean, text: string }} */
  function declinePhone(id, stepId) {
    const task = reconcile(store.get(id));
    if (!task) return { ok: false, text: `No task ${id}.` };
    const step = task.steps.find(s => s.id === stepId);
    if (task.status !== 'awaiting_phone' || !step?.phone) return { ok: false, text: `Task ${id} is not waiting for the phone at ${stepId}.` };
    delete step.phone;
    step.status = 'failed';
    step.result = { ok: false, text: 'He declined on the phone', t: now() };
    set(task, 'failed', 'declined on the phone');
    dropSecrets(id);
    const err = persist(task);
    if (!err) emit('task', { id, step: step.id, status: 'failed' });
    return { ok: !err, text: err || reportFailed(task, step, 'he declined on the phone') };
  }

  function active() {
    const t = heads().find(x => !isFinished(x));
    return t ? { id: t.id, title: t.title, status: t.status, done: t.done, total: t.total } : null;
  }

  // The newest task still open for control (a failed one counts: it can be replanned or cancelled).
  function current() {
    const t = heads().find(x => !isClosed(x));
    return t ? { id: t.id, status: liveStatus(t) } : null;
  }

  /** @param {number} withinMs */
  function lastFinished(withinMs) {
    const t = heads().find(x => x.status === 'done' || x.status === 'failed');
    return t && now() - (t.updated || 0) <= withinMs ? { id: t.id, status: t.status } : null;
  }

  return {
    start, resume, replan, status, onConfirmResolved, onConfirmReasked, active, current, lastFinished, describe, execute, answerPhone, declinePhone,
    idle: () => Promise.allSettled([...runs.values()]).then(() => undefined),   // every run in progress has stopped
    pause: id => control(id, 'paused'),
    cancel: id => control(id, 'cancelled'),
  };
}

module.exports = { createTaskRunner };
