'use strict';
// Turn contracts, checked by `npm run typecheck`. Types only: nothing here runs.
// Written from src/core/orchestrator.js (send / runTurn), src/core/turn/machine.js, src/core/turn/gate.js and src/core/brain/plan.js.
// The orchestrator keeps most of a turn's state in locals of runTurn(); TurnContext below is only what is shared by reference today
// (the `turn` record that tools and the task runner read). TurnPlan is the route a turn is given before any model call.
// Stage, Degraded, StageTrace, TurnBudget (turn/pipeline.js, turn/budget.js) and PolicyRule, Policy, TurnView (turn/policy.js) are the contracts of the pipeline runner and the validator table.

/** @typedef {'IDLE' | 'PERCEIVING' | 'RECALLING' | 'FILTERING' | 'LINKING' | 'PLANNED' | 'EXECUTING' | 'COMPOSING' | 'COMPOSED' | 'EMITTING' | 'DONE'} TurnState  forward-only; COMPOSING back to EXECUTING is the one way back */
/** @typedef {'DONE' | 'STOPPED' | 'FAILED' | 'SUPERSEDED'} TerminalTurnState */
/** @typedef {{ state: string, ms: number, next?: string, why?: string }} TurnTraceStep  time spent in a state, in order; the last step is the current state so far; next/why only when the move was given a reason (a validator rule, 'tools', 'cap', 'model') */

/**
 * One state machine per turn (turn/machine.js createTurnMachine).
 * @typedef {object} TurnMachine
 * @property {string} turnId
 * @property {string} state                         getter; a TurnState or a TerminalTurnState (kept a string: the machine takes any name and validates it at runtime)
 * @property {boolean} terminal                      getter
 * @property {(s: string) => boolean} is
 * @property {(next: string, why?: string) => string} to  strict move; throws TurnStateError when illegal; why is kept on the trace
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
 * @property {true} [superseded]  a follow-up replaced this turn before it acted: no reply, the follow-up's own send() carries the answer
 * @property {true} [busy]        a remote request that waited out its cap: reply is the "busy" answer
 */

/**
 * What a stage gets: the orchestrator's options (deps) and this turn's values, with signal = the turn's signal joined with the stage's own deadline.
 * Loose on purpose: each stage file documents the fields it reads.
 * @typedef {Record<string, any>} StageCtx
 */

/**
 * One prep step of a turn (turn/stages/*.js), run by turn/pipeline.js. It returns what it found; the orchestrator applies it, so a stage
 * that missed its deadline can never write anything late.
 * @typedef {object} Stage
 * @property {string} name
 * @property {number | null} deadlineMs                      null: only the turn budget limits it
 * @property {boolean} required                              a failure or missed deadline fails the turn; otherwise the turn goes on with the fallback
 * @property {(ctx: StageCtx) => any} run                    returns a value, or degraded(reason, value)
 * @property {(ctx: StageCtx) => boolean} [when]             false: the stage is skipped
 * @property {any} [fallback]                                value (or fn(ctx)) used when the stage degrades or is skipped
 * @property {string} [warn]                                 start of the log line when it degrades
 */

/**
 * @template [T=any]
 * @typedef {{ reason: string, value: T }} Degraded  the marker degraded() returns (a symbol key tells it from a plain value)
 */

/** @typedef {{ name: string, status: 'ok' | 'degraded' | 'skipped', ms: number, reason?: string }} StageTrace  rides on the 'turn' event as `stages` */

/**
 * @typedef {object} TurnBudget
 * @property {number} ms
 * @property {() => number} left
 * @property {() => number} spent
 * @property {boolean} expired   the turn was aborted because the budget ran out
 * @property {() => void} expire   end the budget now (aborts the turn with reason 'budget')
 * @property {() => void} pause    stop the clock (a model round waiting for its first chunk: a cold load is not charged)
 * @property {() => void} resume
 * @property {() => void} stop
 */

/**
 * What the validator rules read when a draft is checked: plain values taken at that moment (turn/policy.js).
 * @typedef {object} TurnView
 * @property {string} source
 * @property {any} hints
 * @property {any[] | undefined} useTools        the tool specs offered this round
 * @property {boolean} toolsCapable              the provider can call tools
 * @property {boolean} hasTools                  a tool runner exists
 * @property {number} toolRounds
 * @property {number} okTools                    tools that ran and can back an action claim
 * @property {string | undefined} error
 * @property {boolean} stopped
 * @property {boolean} aborted
 * @property {string | null} question            a confirm tool is waiting for the user's yes
 * @property {string[] | null} picked
 * @property {any[]} messages
 * @property {number} turnStart
 * @property {(text: string, max: number) => string} capText
 * @property {(refusal: boolean) => void} escalate  re-plan the turn as a tool turn (router miss)
 */

/**
 * A validator rule: an ordered entry in RULES. See turn/policy.js for the field notes.
 * @typedef {object} PolicyRule
 * @property {string} name
 * @property {number} maxTries
 * @property {(draft: { text: string }, c: TurnView) => any} applies  falsy, or data for nudge/log/escalate
 * @property {(draft: { text: string }, c: TurnView, data: any) => string} nudge
 * @property {(draft: { text: string }, c: TurnView, data: any) => string} log
 * @property {(c: TurnView, data: any) => void} [escalate]
 * @property {(c: TurnView) => boolean} [canRetry]
 * @property {(draft: { text: string }, c: TurnView) => void} [spent]
 */

/**
 * @typedef {object} Policy
 * @property {(draft: { text: string }, c: TurnView) => ({ rule: string, nudge: string, log: string } | null)} check
 * @property {(name: string) => boolean} take
 * @property {(name: string) => void} mark
 * @property {(name: string) => boolean} fired
 * @property {(name: string) => number} tries
 */

/**
 * What turn/queue.js enter() resolves: the turn may run (release() when it ends), or it waited longer than its lane's cap.
 * @typedef {{ ok: true, release: () => void } | { ok: false, waitedMs: number }} QueueSlot
 */

/** @typedef {'voice' | 'text' | 'remote' | 'background'} ModelLane  turn/arbiter.js, highest first; a caller that does not say who it is is 'background' */

/**
 * What the arbiter hands the slot to a caller as (turn/arbiter.js acquire): signal aborts when the caller's does or when a background holder must yield.
 * @typedef {{ signal: AbortSignal, release: () => void }} ModelLease
 */

module.exports = {};
