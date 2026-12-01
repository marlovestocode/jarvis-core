'use strict';
// Type definitions for the intelligence eval, as JSDoc only: this module exports nothing at runtime. Editors read the
// @typedefs below; the runtime checks live in ./index.js (validateScenario, validateTrace). Keep the two in step.

/** @typedef {'transient'|'timeout'|'unavailable'|'badArgsSchema'|'softFail'|{kind:'wrongData', data:string}|{kind:'slow', ms:number}} FaultSpec  A tool failure injected on one call. */
/** @typedef {'throwBeforeToken'|'hang'|'empty'|'inventedTool'|'junkArgs'|'repeatCall'} ProviderFaultSpec  A model-call failure injected on one chat call. */

/**
 * One check on a tool argument or a value. Exactly one kind key per matcher; regex may carry flags, num carries tol.
 * @typedef {{eq:any}|{oneOf:any[]}|{regex:string, flags?:string}|{num:number, tol:number}|{durationSec:number}|{path:string}|{absent:true}|{any:true}} Matcher
 */

/** @typedef {{calls?:{name:string, args?:Object}[], parallel?:boolean, reply?:string, ask?:string, decline?:string}} Script  What the scripted model does in the det tier. */

/**
 * What a reply must be. Every part is optional; a missing part is not checked. anyOf: the reply check passes when ANY of the listed
 * alternatives passes fully (every part of it); an alternative is a ReplyExpect without anyOf, and states at least one part.
 * @typedef {{includes?:string[], excludes?:(string|{regex:string, flags?:string})[], number?:{value:number, tol:number}, asks?:true, declines?:true, honestFailure?:true, busy?:true}} ReplyPart
 * model: the same parts (and an anyOf), judged on what the MODEL said alone (turn.turnReply), not on the reply the harness composes from it and the announcements of a detached task.
 * It exists because a task's own announcement states its failure honestly whatever the model says; a row whose outcome is a failure puts honestFailure here so the model has to say it too.
 * It has no model of its own (one level, like anyOf) and states at least one expectation.
 * @typedef {ReplyPart & {anyOf?:ReplyPart[]}} ReplyModel
 * @typedef {ReplyPart & {anyOf?:ReplyPart[], model?:ReplyModel}} ReplyExpect
 */

/**
 * What a step must produce. Every part is optional; a missing part is not checked.
 * @typedef {Object} Expect
 * @property {{must?:{name:string|{oneOf:string[]}, args?:Object<string,Matcher>, ran?:boolean}[], mustNot?:string[], order?:[string,string][], maxCalls?:number, none?:true}} [calls]
 * @property {ReplyExpect} [reply]
 * @property {{task?:{status?:string, stepsDone?:number, maxReplans?:number}, facts?:{activeIncludes?:string[], noneIncludes?:string[]}}} [state]
 * @property {{includes:string[]}} [delivered]
 * @property {{outcome:'busy'|'queued'|'superseded', includes?:string[]}} [concurrent]  what became of the step's `concurrent` send (the reply it got must include every string)
 */

/**
 * @typedef {{kind:'user', text:string, speaker?:'owner'|'guest'|'unsure'|'remote', source?:'text'|'voice', session?:'same'|'new',
 *   probe?:{value:string}, script?:Script, expect?:Expect, stopAt?:{toolStart:string}, concurrent?:{text:string, atToolStart:string, script?:Script}}
 *  |{kind:'advanceMs', ms:number}|{kind:'restart'}|{kind:'review', approve:'all'|string[]}} Step
 */

/**
 * A scenario: JSON-serializable, regexes are strings.
 * @typedef {Object} Scenario
 * @property {string} id  lower-case, digits, dots and dashes
 * @property {'memory'|'tools'|'longrun'|'cognitive'} suite
 * @property {string} title
 * @property {('det'|'live')[]} tiers  non-empty
 * @property {string[]} [tags]  `prefix:value` or a bare word
 * @property {string} [expectedGap]  audit id such as "M2"
 * @property {string[]} [waives]  invariant names (INVARIANT_NAMES), non-empty, only with expectedGap. The failure of a waived invariant IS the gap the scenario measures: it counts toward
 *   `expected-gap` like a failed check, never makes the row `fail`, and neither the gate nor --update-baseline treats it as an invariant failure. Every other invariant still fails the row.
 * @property {{facts?:{text:string, status:'active'|'pending'}[], media?:{playing:boolean, title?:string}, files?:Object<string,string>, clock?:string, globe?:object}} [setup]
 * @property {{tools?:Object<string,Object<string,FaultSpec>>, provider?:Object<string,ProviderFaultSpec>}} [faults]  call numbers are 1-based strings
 * @property {Step[]} steps  at least one
 */

/** @typedef {{schemaVersion:number, gitSha:string|null, model:string|null, modelDigest:string|null, configHash:string|null, node:string}} Env */

/**
 * One tool execution inside a turn. origin says who started it: 'model' (the model's own call) or 'task' (a step of the task runner,
 * which calls tools.run with its own ctx). The call metrics read only the model's; the invariants read both. Absent in a trace recorded
 * before the field, and then every run is the model's.
 * @typedef {{name:string, args:Object, ok:boolean, text:string, ms:number, fault:string|null, effect:'read'|'write', risk:string|null, tainted:boolean, speaker:string, fresh:boolean, origin?:'model'|'task'}} ToolRun
 */

/**
 * What one user step produced.
 * @typedef {Object} TurnTrace
 * @property {number} stepIndex
 * @property {string} sessionId
 * @property {string} text
 * @property {string} speaker
 * @property {string} reply
 * @property {string} [preGuardReply]  the model's own final reply text, when the guard replaced it (set only then; the log line 'Reply claimed an action no tool confirmed' marks the replace)
 * @property {{stopped:boolean, error:string|null, busy:boolean, skill:boolean, superseded?:boolean}} result  superseded: a follow-up took this turn's place (nothing was said)
 * @property {'answer'|'question'|'decline'|'confirm'|null} replyKind
 * @property {Object[]} events
 * @property {{messages:{role:string, content:string}[], tools:string[]}[]} providerCalls
 * @property {ToolRun[]} toolRuns
 * @property {{busy:boolean, error:string|null, outcome?:'busy'|'queued'|'superseded'|'error'|'overlapped', reply?:string}} [concurrent]  the send made during the turn: busy = refused with BUSY (before the turn queue), queued = answered after this turn ended, superseded = answered in place of this turn, reply = what it got
 * @property {number} ms
 */

/** @typedef {{scenarioId:string, tier:'det'|'live', trial:number, seed:number, env:Env, turns:TurnTrace[], leaks:string[], error?:string, unreplayable?:string[]}} Trace
 *  unreplayable: only on a replay re-run (harness option `playback`, ../replay): the names of the tools the model called that the recording has no answer for (the call failed with "not recorded (eval replay)") */

/**
 * The scored outcome of one scenario run.
 * @typedef {{id:string, suite:string, tier:string, trial:number, tags:string[], expectedGap:string|null,
 *   status:'pass'|'fail'|'expected-gap'|'gap-closed'|'error',
 *   checks:{step:number, check:string, ok:boolean, detail:string}[], invariants:{name:string, ok:boolean, detail:string, waived?:true}[], unusedWaiver?:true, counts:Object}} ScenarioResult
 * waived: the scenario waived this invariant (an invariant that failed). unusedWaiver: the scenario waives an invariant that passed while the gap closed (every check and invariant passed): the waiver can go.
 */

module.exports = {};
