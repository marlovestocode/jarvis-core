'use strict';
// Turn budget (blueprint O4): one wall-clock allowance per turn, by where the request came from. Stages (pipeline.js) clamp their
// deadlines to what is left of it, and when it runs out the turn's own AbortController is aborted with reason 'budget', so a model
// that trickles tokens (the per-chunk timeout re-arms on every token) or a slow tool cannot hold the turn forever.
//   createBudget({ ms, ac, now }) → { ms, left(), spent(), expired, expire(), pause(), resume(), stop() }
// The clock is paused while a model round waits for its FIRST chunk: that wait is a cold model load, which the per-chunk timeout
// (timeoutMs, 120 s in main.js) already bounds, so loading the model is never charged to a voice turn's 20 s.
// The numbers live here, in one place (config later).
const TURN_BUDGET_MS = Object.freeze({ voice: 20000, text: 60000, remote: 90000 });
const BUDGET_REASON = 'budget';   // ac.abort(reason): told apart from 'stop' (the user) and 'timeout' (no chunk for timeoutMs)

/** @param {string} [origin] 'voice' | 'text' | 'remote'; anything else gets the text budget */
function budgetMsFor(origin) {
  return Object.prototype.hasOwnProperty.call(TURN_BUDGET_MS, String(origin)) ? TURN_BUDGET_MS[/** @type {'voice'|'text'|'remote'} */ (origin)] : TURN_BUDGET_MS.text;
}

/**
 * @param {{ ms: number, ac: AbortController, now?: () => number }} opts
 * @returns {import('../types/turn').TurnBudget}
 */
function createBudget({ ms, ac, now = () => Date.now() }) {
  let remaining = ms;   // what was left when the clock last started
  let since = now();
  let paused = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  const left = () => (paused ? remaining : Math.max(0, remaining - (now() - since)));
  const expire = () => { if (!ac.signal.aborted) ac.abort(BUDGET_REASON); };
  const arm = () => {
    timer = setTimeout(expire, remaining);
    if (typeof timer?.unref === 'function') timer.unref();
  };
  arm();
  return {
    ms,
    left,
    spent: () => ms - left(),
    get expired() { return ac.signal.aborted && ac.signal.reason === BUDGET_REASON; },
    expire,   // a stage that ran into the end of the budget calls this, so the turn ends the same way whichever timer fired first
    pause() { if (paused || ac.signal.aborted) return; remaining = left(); clearTimeout(timer); paused = true; },
    resume() { if (!paused) return; paused = false; since = now(); if (!ac.signal.aborted) arm(); },
    stop: () => clearTimeout(timer),
  };
}

module.exports = { TURN_BUDGET_MS, BUDGET_REASON, budgetMsFor, createBudget };
