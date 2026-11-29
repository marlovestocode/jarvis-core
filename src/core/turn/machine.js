'use strict';
// Turn state machine (docs/specs/2026-11-23-gated-reply-pipeline-design.md §2). One per turn.
// States move forward only; stages may be skipped (a fast-path answer goes PERCEIVING → COMPOSED). The one way back is
// COMPOSING → EXECUTING: a draft that failed validation sends the turn back for another round. A terminal state ends it.
//   createTurnMachine({ turnId, now }) → { turnId, state, to(next, why?), reach(next), assert(state), is(state), terminal, trace() }
// to(next, why): why names the reason for the move (a validator rule, 'tools', 'cap'); it rides on the step that is left, so a retry reads
// { state: 'COMPOSING', ms, next: 'EXECUTING', why: 'claim' } in the trace. The orchestrator moves with to(); reach() is for callers that only know "at least this far".
const STATES = ['IDLE', 'PERCEIVING', 'RECALLING', 'FILTERING', 'LINKING', 'PLANNED', 'EXECUTING', 'COMPOSING', 'COMPOSED', 'EMITTING', 'DONE'];
const TERMINAL = new Set(['DONE', 'STOPPED', 'FAILED', 'SUPERSEDED']);
const ORDER = new Map(STATES.map((s, i) => [s, i]));

/** @typedef {import('../types/turn').TurnMachine} TurnMachine */

class TurnStateError extends Error {
  /** @param {string} message */
  constructor(message) { super(message); this.name = 'TurnStateError'; }
}
class GateClosedError extends TurnStateError {
  /** @param {string} state */
  constructor(state) { super(`reply gate is closed: emission needs COMPOSED, turn is ${state}`); this.name = 'GateClosedError'; }
}

/**
 * @param {{ turnId?: string, now?: () => number }} [opts]
 * @returns {TurnMachine}
 */
function createTurnMachine({ turnId = '', now = Date.now } = {}) {
  let state = 'IDLE';
  let since = now();
  /** @type {import('../types/turn').TurnTraceStep[]} how long the turn spent in each state, in order */
  const steps = [];

  /** @param {string} next  @param {string} [why] */
  function to(next, why) {
    if (TERMINAL.has(state)) throw new TurnStateError(`turn ${turnId} already ended (${state}); cannot move to ${next}`);
    const ok = (next === 'STOPPED' || next === 'FAILED' || next === 'SUPERSEDED')
      ? state !== 'EMITTING'   // once emission started it finishes: a half-sent reply is never cut off by the machine
      : ORDER.has(next) && (ORDER.get(next) > ORDER.get(state) || (state === 'COMPOSING' && next === 'EXECUTING'));
    if (!ok) throw new TurnStateError(`turn ${turnId}: illegal move ${state} → ${next}`);
    const t = now();
    steps.push(why ? { state, ms: t - since, next, why } : { state, ms: t - since });
    state = next;
    since = t;
    return state;
  }
  // move forward only if that is a move forward (stages are coarse in the orchestrator today: "at least this far")
  /** @param {string} next */
  function reach(next) {
    if (state === next || TERMINAL.has(state)) return state;
    if (ORDER.has(next) && ORDER.get(next) < ORDER.get(state) && !(state === 'COMPOSING' && next === 'EXECUTING')) return state;
    return to(next);
  }
  /** @param {string} expected */
  function assert(expected) {
    if (state !== expected) throw expected === 'COMPOSED' ? new GateClosedError(state) : new TurnStateError(`turn ${turnId}: expected ${expected}, is ${state}`);
  }
  return {
    turnId,
    get state() { return state; },
    get terminal() { return TERMINAL.has(state); },
    is: s => state === s,
    to,
    reach,
    assert,
    trace: () => [...steps, { state, ms: now() - since }],
  };
}

module.exports = { createTurnMachine, TurnStateError, GateClosedError, STATES };
