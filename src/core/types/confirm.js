'use strict';
// Confirmation contracts, checked by `npm run typecheck`. Types only: nothing here runs.
// Written from src/core/pc/confirm.js. A confirm tool does not act: it calls propose(); the user's next turn reaches handle().

/** @typedef {string | { text: string, undo?: unknown }} ActionOutcome  what action.run() returns; undo goes to the action log */

/**
 * The exact action kept until the user answers. Changing it after the user was asked makes handle() refuse (fingerprint check).
 * @typedef {object} PendingAction
 * @property {string} tool
 * @property {string} summary                        the question text, e.g. "Close Spotify"
 * @property {unknown} args
 * @property {() => Promise<ActionOutcome | string> | ActionOutcome | string} run
 * @property {unknown} [undid]                       how the action was undone, for the action log
 */

/**
 * pendingInfo(): who is waiting, without the closure.
 * @typedef {object} PendingInfo
 * @property {string} tool
 * @property {string} summary
 * @property {string} id                             random per proposal
 * @property {string} fingerprint                    16 hex chars: sha256 of tool + canonical args
 */

/**
 * onResolved(r): told once the action ran, the user said no, or a newer proposal replaced it. A task step waits on it.
 * A string it returns is added to the reply on its own line (never for dropped).
 * @typedef {PendingInfo & { ok: boolean, text: string, declined: boolean, dropped?: boolean }} ResolvedEvent
 */

/**
 * onReasked(r): the yes ran the first action and it proposed a follow-up question (e.g. "still open, force close it?").
 * The new question's info, plus the one it follows.
 * @typedef {PendingInfo & { from: string, fromId: string, fromFingerprint: string }} ReaskedEvent
 */

/** @typedef {{ reply: string, record: string, tool: string, ok: boolean }} ConfirmReply  what handle() returns for the user's own words; null = not an answer to the question */

/**
 * @typedef {object} ConfirmOptions
 * @property {() => number} [now]
 * @property {number} [ttlMs]                         60000
 * @property {{ write(entry: object): void } | null} [actionLog]
 * @property {((r: ResolvedEvent) => string | void) | null} [onResolved]
 * @property {((r: ReaskedEvent) => void) | null} [onReasked]
 */

/**
 * @typedef {object} Confirm
 * @property {(action: PendingAction) => string} propose   the question, prefixed with NEEDS_OK
 * @property {(text: string) => Promise<ConfirmReply | null>} handle
 * @property {() => PendingAction | null} pending
 * @property {() => PendingInfo | null} pendingInfo
 * @property {() => void} clear
 */

module.exports = {};
