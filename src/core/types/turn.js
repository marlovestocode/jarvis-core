'use strict';
// Turn contracts, checked by `npm run typecheck`. Types only: nothing here runs.
// Written from src/core/orchestrator.js (send / runTurn), src/core/turn/machine.js, src/core/turn/gate.js and src/core/brain/plan.js.
// The orchestrator keeps most of a turn's state in locals of runTurn(); TurnContext below is only what is shared by reference today
// (the `turn` record that tools and the task runner read). TurnPlan is the route a turn is given before any model call.
// The named stages of the blueprint (src/core/turn/stages/*) do not exist yet, so there is no stage input/output type.

/** @typedef {'IDLE' | 'PERCEIVING' | 'RECALLING' | 'FILTERING' | 'LINKING' | 'PLANNED' | 'EXECUTING' | 'COMPOSING' | 'COMPOSED' | 'EMITTING' | 'DONE'} TurnState  forward-only; COMPOSING back to EXECUTING is the one way back */
/** @typedef {'DONE' | 'STOPPED' | 'FAILED' | 'SUPERSEDED'} TerminalTurnState */
/** @typedef {{ state: string, ms: number }} TurnTraceStep  time spent in a state, in order; the last step is the current state so far */

/**
 * One state machine per turn (turn/machine.js createTurnMachine).
 * @typedef {object} TurnMachine
 * @property {string} turnId
 * @property {string} state                         getter; a TurnState or a TerminalTurnState (kept a string: the machine takes any name and validates it at runtime)
 * @property {boolean} terminal                      getter
 * @property {(s: string) => boolean} is
 * @property {(next: string) => string} to           strict move; throws TurnStateError when illegal
 * @property {(next: string) => string} reach        move only if forward ("at least this far"); a no-op otherwise
 * @property {(expected: string) => void} assert     throws GateClosedError when expected is COMPOSED and the turn is not
 * @property {() => TurnTraceStep[]} trace
 */

/** @typedef {{ emit: (text: string, kind?: ReplyKind) => string, readonly sent: boolean }} ReplyGate  the ONLY place reply text reaches the bus (turn/gate.js) */
/** @typedef {'answer' | 'question' | 'decline' | 'confirm'} ReplyKind */

/** @typedef {'owner' | 'unsure' | 'guest' | 'remote'} Speaker  orchestrator speakerOf(); the owner is the default */
/** @typedef {'text' | 'voice' | 'remote' | string} TurnOrigin  the `source` option of send(); a remote (Discord) turn reports 'remote' on turn.phase */

/**
 * Options of orchestrator.send(sessionId, text, opts).
 * @typedef {object} TurnOptions
 * @property {string} [source]      'text' by default
 * @property {Speaker | undefined} [speaker]  absent = owner
 */

/**
 * The record shared by reference across one turn: tools see it as ctx.turn, the task runner mutates tainted on it.
 * An owner turn starts { source, tainted: false }; any other speaker starts { source, tainted: true, speaker }.
 * @typedef {object} TurnContext
 * @property {string} source
 * @property {boolean} tainted     outside text came in, or the speaker is not known to be the owner
 * @property {Speaker} [speaker]   present only on a non-owner turn
 */

/**
 * Routing hints for one turn (route() from brain/router, adjusted by brain/plan.js).
 * @typedef {object} RouteHints
 * @property {string} [tier]       e.g. 'fast' | 'deep'
 * @property {boolean} [tools]     false = a plain chat turn
 * @property {boolean} [think]
 * @property {string} [reason]
 * @property {number} [depth]
 * @property {number} [steps]
 * @property {string} [prefer]     'fast': voice single-step request
 * @property {string} [avoid]      model that just failed or is cooling
 */

/**
 * What brain/plan.js plan() returns: the route and the tool groups for the turn. Fixed before the model is called (machine reaches PLANNED).
 * @typedef {object} TurnPlan
 * @property {RouteHints | undefined} hints
 * @property {string[] | null} picked                    skill group ids in scope; null = no groups
 * @property {{ tools: Set<string>, models: Set<string> }} avoid  cooling tools and models
 * @property {string[]} notes                            why the plan changed, e.g. 'confirm pending', 'voice: fast'
 */

/**
 * What send() resolves to.
 * @typedef {object} TurnResult
 * @property {string} reply
 * @property {boolean} stopped
 * @property {string} sessionId
 * @property {string | true} [skill]  set when a fast-path skill answered: the tool name, or true
 * @property {string} [error]
 */

module.exports = {};
