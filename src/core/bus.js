// Typed event bus. Every event is { type, t, ...payload }. on('*') sees all. Delivery is synchronous.
// Optional envelope fields (ADR A-005) ride in the payload: id, source, trust, corr.
// corr: bus.withCorr(id, fn) runs fn (and everything it awaits) with a correlation id; an event emitted meanwhile
// that has no corr of its own gets it. The orchestrator wraps each turn, so tool, net and log events join the turn.
// Event types and payloads: src/core/types/bus.js (BusEventMap).
const { AsyncLocalStorage } = require('node:async_hooks');

/** @typedef {import('./types/bus').Bus} Bus */
/** @typedef {import('./types/bus').AnyBusEvent} AnyBusEvent */

/**
 * @param {{ onError?: (err: unknown, ev: AnyBusEvent) => void }} [opts]
 * @returns {Bus}
 */
function createBus({ onError = () => {} } = {}) {
  /** @type {Map<string, Set<(ev: any) => void>>} type -> listeners */
  const subs = new Map();
  /** @type {AsyncLocalStorage<string>} */
  const scope = new AsyncLocalStorage();

  /** @param {string} type @param {(ev: any) => void} fn */
  function on(type, fn) {
    if (!subs.has(type)) subs.set(type, new Set());
    subs.get(type).add(fn);
    return () => subs.get(type)?.delete(fn);
  }

  /** @param {Set<(ev: any) => void> | undefined} set @param {AnyBusEvent} ev */
  function deliver(set, ev) {
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(ev); } catch (err) { onError(err, ev); }
    }
  }

  /** @param {string} type @param {object} [payload] */
  function emit(type, payload = {}) {
    /** @type {AnyBusEvent} */
    const ev = { ...payload, type, t: Date.now() };
    const corr = scope.getStore();
    if (corr !== undefined && ev.corr === undefined) ev.corr = corr;
    deliver(subs.get(type), ev);
    deliver(subs.get('*'), ev);
  }

  /** @template T @param {string} corr @param {() => T} fn @returns {T} */
  const withCorr = (corr, fn) => scope.run(corr, fn);

  return { emit, on, withCorr };
}

module.exports = { createBus };
