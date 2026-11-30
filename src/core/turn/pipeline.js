'use strict';
// Stage runner (blueprint O1-O3, spec P3/P7). A stage is { name, deadlineMs, required, run(ctx), when?, fallback?, warn? }:
//   run(ctx) returns its value, or degraded(reason, value) to say "I could not do it fully, use this instead".
//   deadlineMs: how long it may take (null = only the turn budget); the stage's own signal aborts at the deadline and the result is dropped,
//     so a stage returns what it found and the orchestrator applies it; a late stage never writes anything.
//   required: a failure rethrows (the turn fails, as it did before the stage existed). Optional: the turn goes on with the fallback.
//   when(ctx): false skips the stage ('skipped' on the trace). fallback: value (or fn(ctx)) used when it degrades or is skipped.
//   warn: the log line start when it degrades ("Memory recall failed").
// Every stage run is recorded on the trace as { name, status: 'ok' | 'degraded' | 'skipped', ms, reason? }; a degrade also logs a warn on the bus,
// at most once per stage per WARN_EVERY_MS (the count of the ones held back rides on the next line). Same sync bus, no engine: this is Promise.race.
const WARN_EVERY_MS = 30000;
const DEGRADED = Symbol('degraded');

/**
 * @template T
 * @param {string} reason
 * @param {T} [value]  what the caller should use instead
 * @returns {any}  a marker (typed any so a stage's return type stays its own value type); see Degraded in types/turn.js
 */
function degraded(reason, value) { return { [DEGRADED]: true, reason: String(reason), value }; }
const isDegraded = v => !!v && typeof v === 'object' && v[DEGRADED] === true;
const messageOf = err => String(err?.message || err);

/** One per orchestrator: remembers when each stage last warned, so a stage that degrades every turn does not flood the log. */
/** @param {{ bus: import('../types/bus').Bus, now?: () => number, everyMs?: number }} opts */
function createWarner({ bus, now = () => Date.now(), everyMs = WARN_EVERY_MS }) {
  /** @type {Map<string, { at: number, held: number }>} */
  const last = new Map();
  /** @param {string} name  @param {string} text */
  function warn(name, text) {
    const m = last.get(name);
    const t = now();
    if (m && t - m.at < everyMs) { m.held++; return false; }
    const held = m?.held || 0;
    last.set(name, { at: t, held: 0 });
    bus.emit('log', { level: 'warn', text: held ? `${text} (${held} more since the last line)` : text });
    return true;
  }
  // a best-effort step that must not break the turn: its failure is a (rate-limited) warn, never silence
  /** @template T @param {string} name @param {string} label @param {() => T} fn @param {T} [fallback] @returns {T | undefined} */
  function soft(name, label, fn, fallback) {
    try { return fn(); } catch (err) { warn(name, `${label}: ${messageOf(err)}`); return fallback; }
  }
  return { warn, soft };
}

/**
 * @param {{ bus: import('../types/bus').Bus, signal: AbortSignal, budget?: import('../types/turn').TurnBudget | null, warner?: ReturnType<typeof createWarner>, now?: () => number }} opts
 */
function createPipeline({ bus, signal, budget = null, warner = createWarner({ bus }), now = () => Date.now() }) {
  /** @type {import('../types/turn').StageTrace[]} */
  const trace = [];
  const fallbackOf = (stage, ctx) => (typeof stage.fallback === 'function' ? stage.fallback(ctx) : stage.fallback);

  /**
   * Run one stage. Resolves its value (or its fallback); rejects only when the stage is required and threw or missed its deadline.
   * @param {import('../types/turn').Stage} stage  @param {any} ctx
   */
  async function run(stage, ctx) {
    /** @type {import('../types/turn').StageTrace} */
    const rec = { name: stage.name, status: 'ok', ms: 0 };
    trace.push(rec);
    if (stage.when && !stage.when({ ...ctx, signal })) { rec.status = 'skipped'; return fallbackOf(stage, ctx); }
    if (signal.aborted) { rec.status = 'degraded'; rec.reason = 'aborted'; return fallbackOf(stage, ctx); }   // stopped or out of budget: nothing starts
    const t0 = now();
    const own = new AbortController();
    const left = budget ? budget.left() : Infinity;
    const limit = Math.min(stage.deadlineMs ?? Infinity, left);
    const byBudget = left <= (stage.deadlineMs ?? Infinity);   // the turn's time, not the stage's own deadline, is what runs out
    let timer = null;
    let onAbort = null;
    const cut = new Promise(resolve => {
      if (Number.isFinite(limit)) timer = setTimeout(() => {
        own.abort('deadline');
        if (byBudget) budget?.expire();   // the turn ends the same way whichever timer fired first
        resolve(byBudget ? { cut: 'turn budget ran out', quiet: true } : { cut: `deadline ${stage.deadlineMs} ms passed` });
      }, limit);
      onAbort = () => resolve({ cut: 'aborted', quiet: true });   // stop() or the turn budget: not the stage's fault
      if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
    });
    /** @type {{ status: import('../types/turn').StageTrace['status'], reason?: string, quiet?: boolean, value?: any, fail?: any }} */
    let out;
    try {
      const work = Promise.resolve().then(() => stage.run({ ...ctx, signal: AbortSignal.any([signal, own.signal]) }));
      work.catch(() => {});   // it may reject after the race is lost
      const r = await Promise.race([work.then(value => ({ value }), error => ({ error })), cut]);
      if ('cut' in r) {
        out = { status: 'degraded', reason: r.cut, quiet: r.quiet, value: fallbackOf(stage, ctx), fail: stage.required && !r.quiet ? new Error(`stage ${stage.name}: ${r.cut}`) : null };
      } else if ('error' in r) {
        out = { status: 'degraded', reason: messageOf(r.error), value: fallbackOf(stage, ctx), fail: stage.required ? r.error : null };
      } else if (isDegraded(r.value)) {
        out = { status: 'degraded', reason: r.value.reason, value: r.value.value !== undefined ? r.value.value : fallbackOf(stage, ctx), fail: null };
      } else out = { status: 'ok', value: r.value };
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
      rec.ms = now() - t0;
    }
    rec.status = out.status;
    if (out.reason) rec.reason = out.reason;
    if (out.status === 'degraded' && !out.quiet) warner.warn(stage.name, `${stage.warn || `Stage ${stage.name} degraded`}: ${out.reason}`);
    if (out.fail) throw out.fail;
    return out.value;
  }

  return { run, trace: () => trace.map(r => ({ ...r })), warn: warner.warn, soft: warner.soft };
}

module.exports = { createPipeline, createWarner, degraded, isDegraded, WARN_EVERY_MS };
