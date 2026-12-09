'use strict';
// Task contracts, checked by `npm run typecheck`. Types only: nothing here runs.
// Written from src/core/tasks/plan.js, runner.js and store.js. One JSON file per task: <dir>/<id>.json (store.js).

/** @typedef {'planned' | 'running' | 'paused' | 'awaiting_confirm' | 'awaiting_phone' | 'interrupted' | 'done' | 'cancelled' | 'failed'} TaskStatus  interrupted: swept after a restart; awaiting_phone: a phone_ask step waits on the owner's phone; failed can still be replanned or cancelled */
/** @typedef {'pending' | 'running' | 'done' | 'failed' | 'skipped'} StepStatus */

/**
 * A model-written check on a step's result. Exactly one key is set (plan.js validatePlan enforces it); the keys are optional here so
 * code can read any of them. matches only loads from old files and only runs behind the safe-match gate.
 * @typedef {{ nonEmpty?: boolean, contains?: string, startsWith?: string, matches?: string }} Expect
 */

/**
 * A whole-value reference to an earlier step's result inside a step's args. pick and after exclude each other.
 * pick: a JSON path ("a.b[0]") or a "/regex/flags" (first group, else the match). after: the text after a literal marker on that line.
 * @typedef {object} Ref
 * @property {string} $ref      "s1", "s2": a step before this one
 * @property {string} [pick]
 * @property {string} [after]   non-empty, at most 200 characters
 */

/** @typedef {{ ok: boolean, text: string, t: number }} StepResult  text is capped at 4096 characters in the store */

/**
 * What a phone_ask step asked the owner's phone for, kept on the step while the task is awaiting_phone (runner.js parkForPhone).
 * @typedef {object} PhoneRequest
 * @property {'code' | 'photo' | 'location' | 'ok'} kind
 * @property {string} why                   the model's reason, shown on the phone as a quote only
 * @property {string | null} from           code: the expected sender
 * @property {string | null} of             photo: what to photograph
 * @property {number} asked
 * @property {number} expires               code: 10 minutes after asked, the others 30
 * @property {Record<string, any>} runAs    the asking run's turn (source, speaker, channel, readOutside, tainted, person): the answer runs the rest the same way
 */

/** @typedef {{ kind: string, value?: string, lat?: number, lon?: number, image?: Buffer, description?: string }} PhoneAnswer  answerPhone(): what the owner sent from the phone */

/**
 * A step as the model writes it, before validation.
 * @typedef {object} StepInput
 * @property {string} tool
 * @property {Record<string, any>} [args]  may hold Ref values at any depth
 * @property {Expect} [expect]
 * @property {string} [label]   a few plain words for the phone's checklist
 */

/**
 * A validated, stored step.
 * @typedef {object} Step
 * @property {string} id                    "s1".."s12"
 * @property {string} tool
 * @property {Record<string, any>} args
 * @property {Expect} [expect]
 * @property {string} [label]               at most 80 characters, shown on the phone's agent checklist
 * @property {StepStatus} status
 * @property {number} attempts              tool calls made in the latest run of this step (at most 2)
 * @property {number} [calls]               tool calls ever made for this step: the journal key is taskId:stepId:calls (old files: absent)
 * @property {StepResult | null} result
 * @property {boolean} [asked]              the step is waiting on a confirm question
 * @property {string | null} [askedFor]     summary of that question (display and old files)
 * @property {string} [askedFp]             fingerprint of that question (pc/confirm.js)
 * @property {boolean | 'asked'} [maybeRan] cut off mid-call: it may have acted; 'asked' after the user was asked
 * @property {PhoneRequest} [phone]         a phone_ask step waiting on the owner's phone
 * @property {boolean} [secret]             its answer (a code or a location) is held in memory only; result.text is a redacted line
 */

/**
 * A stored task (store.js file shape).
 * @typedef {object} Task
 * @property {string} id                    /^[a-z0-9]{4,24}$/
 * @property {1} v
 * @property {string} title
 * @property {TaskStatus} status
 * @property {{ source: string | null, sessionId?: string }} origin
 * @property {number} created
 * @property {number} updated
 * @property {number} replans               at most 2
 * @property {Step[]} steps
 * @property {boolean} [tainted]            read outside text: keeps the taint in every later turn that runs it
 * @property {boolean} [hold]               planned from the phone: does not run until the owner approves it there (runner start hold)
 */

/** @typedef {{ id: string, title: string, status: TaskStatus, updated: number }} TaskSummary  store.list() */
/** @typedef {{ id: string, title: string, status: TaskStatus, created: number, updated: number, tainted: boolean, done: number, total: number }} TaskHeader  store.headers(): the in-memory index entry */
/** @typedef {{ ok: boolean, text: string, task?: Task }} TaskRunResult  what start, resume and replan return */
/** @typedef {{ ok: boolean, steps?: Step[], text?: string }} PlanCheck  validatePlan(): steps when ok, text (the refusal) when not. Flat, not a union: narrowing on ok needs strictNullChecks */
/** @typedef {{ ok: boolean, why?: string }} ExpectCheck  check(expect, result): why when not ok */

/**
 * The injected tool runner as the task runner uses it (tools/registry.js createToolRunner).
 * @typedef {object} TaskTools
 * @property {(name: string, args: any, ctx?: { signal?: AbortSignal, turn?: import('./tools').ToolTurn, sessionId?: string, ledger?: object, turnId?: string, stepKey?: string }) => Promise<import('./tools').ToolResult>} run
 * @property {(name: string) => boolean} resolves
 */

/**
 * Persistent store (store.js createTaskStore): one JSON file per task, atomic write.
 * @typedef {object} TaskStore
 * @property {(o: { title: string, steps: Step[], origin: Task['origin'] }) => Task} create   throws when too many tasks are open
 * @property {(id: string) => Task | null} get      a corrupt file is moved to broken/ and read as absent
 * @property {(task: Task) => void} save            caps result text, stamps updated; throws on a write error
 * @property {() => TaskSummary[]} list             newest first
 * @property {() => TaskHeader[]} headers           newest first, from an in-memory index that save and remove keep current (T6)
 * @property {(id: string) => void} remove
 * @property {() => number} sweep                   running to interrupted after a restart; returns how many
 * @property {(id: string, name: string, data: Buffer) => string} saveFile   a step's file in <dir>/<id>/ (name "s2.jpg"); returns its path; removed with the task
 */

/**
 * @typedef {object} TaskRunnerOptions
 * @property {TaskStore} store
 * @property {TaskTools} tools
 * @property {import('./bus').Bus | null} [bus]                  emits 'task' and 'tool'
 * @property {(tool: string) => string | undefined} [riskOf]
 * @property {() => import('./confirm').PendingInfo & { args?: unknown } | null} [confirmPending]  the proposal confirm holds now
 * @property {((task: Task) => void) | null} [onCancel]          a cancelled task's open question must be dropped
 * @property {() => number} [now]
 * @property {(msg: string) => void} [log]
 * @property {number} [retryDelayMs]
 * @property {((tool: string) => boolean) | null} [canRetry]
 * @property {LedgerLike | (() => LedgerLike | null) | null} [ledger]   the action journal's ledger (tools/ledger.js); a getter when it is built later; absent: the runner keeps an in-memory one
 * @property {{ push(item: { kind?: string, text: string, key?: string, ask?: boolean }): void } | (() => { push(item: { kind?: string, text: string, key?: string, ask?: boolean }): void } | null) | null} [proactive]   where the end of a detached run is announced
 * @property {((item: { kind: string, text: string }) => void) | null} [phoneNotify]   a task waiting on the phone: an inbox item for it and the push ping
 * @property {boolean} [detach]   start, resume and replan return at once and the run goes on in the background. Default: on when a proactive engine is given (it announces the end), else they await the run as before
 * @property {boolean} [strict]   an illegal status move throws; default: only in a test run, elsewhere it is logged
 */

/** @typedef {{ checkKey?: (key: string, o?: { idempotent?: boolean }) => object | null, record: (sid: string, name: string, args: any, o?: object) => string }} LedgerLike */

/**
 * @typedef {object} TaskRunner
 * @property {(o: { title?: string, steps: StepInput[], turn?: import('./tools').ToolTurn, sessionId?: string, signal?: AbortSignal, hold?: boolean }) => Promise<TaskRunResult>} start
 * @property {(id: string, o?: { turn?: import('./tools').ToolTurn, signal?: AbortSignal, approved?: boolean }) => Promise<TaskRunResult>} resume
 * @property {(id: string, steps: StepInput[], o?: { turn?: import('./tools').ToolTurn, signal?: AbortSignal }) => Promise<TaskRunResult>} replan
 * @property {(id?: string, o?: { turn?: import('./tools').ToolTurn }) => { ok: boolean, text: string }} status
 * @property {(r: import('./confirm').ResolvedEvent) => string | undefined} onConfirmResolved
 * @property {(r: import('./confirm').ReaskedEvent) => void} onConfirmReasked
 * @property {() => { id: string, title: string, status: TaskStatus, done: number, total: number } | null} active
 * @property {() => { id: string, status: TaskStatus } | null} current   the newest task still open for control
 * @property {(withinMs: number) => { id: string, status: TaskStatus } | null} lastFinished
 * @property {(task: Task) => string} describe
 * @property {(task: Task, o?: { turn?: import('./tools').ToolTurn, signal?: AbortSignal }) => Promise<TaskRunResult>} execute   runs inline under a signal linked to the caller's
 * @property {() => Promise<void>} idle   resolves when every run in progress has stopped
 * @property {(id: string) => { ok: boolean, text: string }} pause
 * @property {(id: string) => { ok: boolean, text: string }} cancel
 * @property {(id: string, stepId: string, answer: PhoneAnswer) => Promise<TaskRunResult & { accepted?: boolean, expired?: boolean }>} answerPhone   the owner's answer to a phone_ask step; resumes the run
 * @property {(id: string, stepId: string) => { ok: boolean, text: string }} declinePhone   he declined on the phone: the step and the task fail
 */

module.exports = {};
