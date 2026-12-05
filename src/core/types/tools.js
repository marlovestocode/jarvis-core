'use strict';
// Tool contracts, checked by `npm run typecheck`. Types only: nothing here runs.
// Written from src/core/tools/registry.js (header comment, exec()), skills/toolcards.js (toolContract) and tools/round.js.
// A tool returns a STRING; the runner wraps it into a ToolResult. Flags are set only when true, so an ordinary result is { ok, text }.
//
// The envelope (blueprint T7): ToolResult.status, set by the runner on every result; tools/result.js has the rules and the adapter.

/** @typedef {'safe' | 'confirm'} ToolRisk  confirm: only starts from the user's own words, and proposes instead of acting (pc/confirm.js) */
/** @typedef {'read' | 'write' | 'external'} ToolEffect  skills/capability.js EFFECT_VALUES */
/** @typedef {'none' | 'read' | 'write' | 'external'} ToolSideEffects  older declaration; 'none' reads as 'read' in toolContract */

/**
 * @typedef {object} ToolVerify  how to check a write worked (toolcards.js toolContract.verify)
 * @property {string} tool                                  read tool that shows the effect
 * @property {(args: any, res?: ToolResult) => any} args    arguments for that tool
 * @property {object | ((text: string) => boolean)} expect  what the read must show
 */

/**
 * @typedef {object} ToolMistake  a wrong name with an obvious meaning
 * @property {RegExp} match
 * @property {(m: RegExpExecArray) => object} [args]
 */

/**
 * What a tool's run() receives as its second argument: the runner's ctx plus the tool's own abort signal.
 * @typedef {{ [k: string]: any }} ToolCtxRest  the real ctx carries more host members (bus, config, ...)
 * @typedef {ToolCtxRest & ToolCtxBase} ToolCtx
 *
 * @typedef {object} ToolCtxBase
 * @property {AbortSignal} [signal]    aborts on the turn's stop or the tool's own timeout
 * @property {ToolTurn} [turn]         the turn's shared record; tools may read tainted/speaker
 * @property {object} [skills]         { catalog, stats(), load?(group), loaded?() }
 * @property {string} [sessionId]
 * @property {string} [turnId]
 * @property {object} [ledger]         execution ledger (tools/ledger.js)
 * @property {boolean} [fresh]         skip the ledger and run
 * @property {boolean} [force]         runner flag, never a model argument
 */

/**
 * The turn record tools and the task runner share by reference. tainted is set when outside text came in.
 * @typedef {object} ToolTurn
 * @property {string} [source]
 * @property {boolean} [tainted]
 * @property {'owner' | 'unsure' | 'guest' | 'remote'} [speaker]  absent on an owner turn
 */

/**
 * A tool definition (one entry of a skill group's tools). The tool is the ONE place that says what it is.
 * @typedef {object} Tool
 * @property {string} name
 * @property {string} description
 * @property {object} params                JSON Schema of the arguments
 * @property {(args: any, ctx: ToolCtx) => string | Promise<string>} run
 * @property {number} [timeoutMs]           default 10000 in the runner
 * @property {string} [hint]                guidance line the prompt shows while the tool is in scope
 * @property {string[]} [aliases]           names the model made up for this tool
 * @property {ToolMistake[]} [mistakes]
 * @property {string[]} [examples]
 * @property {string} [summary]
 * @property {boolean} [untrusted]          the result is outside text: taints the turn, never backs an action claim
 * @property {ToolRisk} [risk]
 * @property {boolean} [needsClean]         durable-state tool: refuses a turn known to be tainted
 * @property {boolean} [summaryExclude]    the chat-summary extractor drops the assistant's words of a turn that ran it (it does not taint the turn)
 * @property {string[]} [journalRedact]     argument names written as [redacted] (and no result text) in the action journal
 * @property {ToolEffect} [effect]
 * @property {ToolSideEffects} [sideEffects]
 * @property {string} [category]
 * @property {boolean} [idempotent]         default: effect === 'read'
 * @property {boolean} [reversible]
 * @property {boolean} [volatile]           a repeat must run again (never answered from the ledger)
 * @property {ToolVerify} [verify]
 * @property {string[]} [requires]
 */

/**
 * ok: the tool did what was asked. soft_fail: it ran and said it did nothing ("Could not find..."). error: it failed ('Error: ...',
 * or ok false). needs_confirm: a confirm tool proposed (NEEDS_OK prefix). unknown: timed out and may already have run.
 * Rules and adapter: tools/result.js (first match wins, in that order: unknown, needs_confirm, error, soft_fail, ok).
 * @typedef {'ok' | 'soft_fail' | 'error' | 'needs_confirm' | 'unknown'} ToolStatus
 */

/**
 * What tools.run() resolves to. Never throws: a failure is ok: false with 'Error: ...' text. `status` is added by the runner to every
 * result (additive: ok, text and the flags below keep their meaning).
 * @typedef {object} ToolResult
 * @property {boolean} ok
 * @property {string} text
 * @property {ToolStatus} [status]   set by registry.run on every result it returns
 * @property {boolean} [untrusted]   only set when true
 * @property {boolean} [denied]      refused before running (guest/remote allowlist, tainted turn)
 * @property {boolean} [badArgs]     arguments did not fit the tool's schema
 * @property {boolean} [timedOut]    the tool's timer fired
 * @property {boolean} [unknown]     timed out and may already have run: the outcome is not a clean failure
 * @property {boolean} [skipped]     the tool did not run (ledger answer or synthetic result)
 * @property {'cached' | 'done' | 'unknown'} [ledger]  which ledger answer this is
 * @property {boolean} [groupLoad]   a skill group was loaded instead of a tool run
 * @property {boolean} [verified]    round.js, after a timed-out write: true = checked and it went through, false = could not confirm
 */

module.exports = {};
