'use strict';
// Model arbiter (blueprint O6): the model is the one scarce resource, so contention is settled where the provider is called, by lane,
// not by rejecting a turn. One slot (a local model runs one request at a time). Lanes, highest first:
//   voice > text (desktop chat) > remote (Discord) > background (memory summariser, anything that does not say who it is)
// A request waits for the slot in lane order (first come first served inside a lane). A request from a turn lane never aborts another turn
// lane's call (a half-finished answer is not worth a few seconds); a BACKGROUND call yields: when any turn lane needs the slot, the
// background holder is aborted (reason 'yield', the caller sees an AbortError and tries later) and background requests wait behind the turns.
//   createArbiter() → { wrap(provider), wrapRegistry(registry), acquire(lane, signal), stats() }
//   wrap(provider) → a provider whose chat() and constrain() take the slot. It keeps every other member as it was. Its default lane is
//     'background'; provider.inLane('voice') gives the same provider bound to another lane (the orchestrator does this per turn, so the
//     interpreter, the repair decodes and the tool-choice question of a turn run in the turn's lane).
// Without an arbiter nothing changes: a provider that was never wrapped has no inLane() and is used as it always was.
const LANES = Object.freeze(['voice', 'text', 'remote', 'background']);
const PRIORITY = new Map(LANES.map((l, i) => [l, i]));
const YIELD_REASON = 'yield';

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

/** @param {string} lane */
const laneOf = lane => (PRIORITY.has(lane) ? lane : 'background');

function createArbiter() {
  /** @type {{ lane: string, ac: AbortController } | null} */
  let holder = null;
  /** @type {Array<{ lane: string, seq: number, grant: () => void }>} */
  const waiting = [];
  let seq = 0;

  function pump() {
    if (holder || !waiting.length) return;
    waiting.sort((a, b) => PRIORITY.get(a.lane) - PRIORITY.get(b.lane) || a.seq - b.seq);
    waiting.shift().grant();
  }

  // a turn lane needs the slot: a background holder gives it up
  function yieldBackground() {
    if (holder && holder.lane === 'background' && waiting.some(w => w.lane !== 'background')) holder.ac.abort(YIELD_REASON);
  }

  /**
   * Take the slot. Resolves { signal, release }: signal aborts when the caller's does or when this holder must yield; release() is idempotent.
   * Rejects with an AbortError when the caller's signal aborts while waiting.
   * @param {string} lane  @param {AbortSignal} [signal]
   */
  function acquire(lane, signal) {
    lane = laneOf(lane);
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      const entry = { lane, seq: seq++, grant: () => {} };
      const onAbort = () => { const i = waiting.indexOf(entry); if (i >= 0) { waiting.splice(i, 1); reject(abortError()); } };
      entry.grant = () => {
        signal?.removeEventListener('abort', onAbort);
        const ac = new AbortController();
        const mine = { lane, ac };
        holder = mine;
        let done = false;
        resolve({
          signal: signal ? AbortSignal.any([signal, ac.signal]) : ac.signal,
          release() { if (done) return; done = true; if (holder === mine) { holder = null; pump(); } },
        });
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      waiting.push(entry);
      if (holder) yieldBackground(); else pump();
    });
  }

  // one call through the slot, as a lane
  async function* chatIn(base, lane, args = {}) {
    const lease = await acquire(lane, args.signal);
    try { yield* base.chat({ ...args, signal: lease.signal }); } finally { lease.release(); }
  }
  async function constrainIn(base, lane, args = {}) {
    const lease = await acquire(lane, args.signal);
    try { return await base.constrain({ ...args, signal: lease.signal }); } finally { lease.release(); }
  }

  /** @template T @param {T} base @param {string} lane @returns {T & { inLane(l: string): T, lane: string }} */
  function view(base, lane) {
    const b = /** @type {any} */ (base);
    return new Proxy(b, {
      get(t, k) {
        if (k === 'chat') return args => chatIn(t, lane, args);
        if (k === 'constrain' && typeof t.constrain === 'function') return args => constrainIn(t, lane, args);
        if (k === 'inLane') return l => view(t, laneOf(l));
        if (k === 'lane') return lane;
        const v = t[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  }

  return {
    acquire,
    wrap: (provider, lane = 'background') => view(provider, laneOf(lane)),
    // a registry (providers/provider.js createRegistry) whose get() hands out arbitrated providers
    wrapRegistry(registry) {
      return { add: item => registry.add(item), get: id => { const p = registry.get(id); return p ? view(p, 'background') : p; }, list: () => registry.list() };
    },
    stats: () => ({ holder: holder?.lane || null, waiting: waiting.map(w => w.lane) }),
  };
}

module.exports = { createArbiter, LANES, YIELD_REASON };
