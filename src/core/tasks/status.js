'use strict';
// Task status machine (blueprint T1): the one table of legal moves and the one writer of `task.status`.
// An illegal move throws in tests (strict) and is logged, then applied, in production: a stuck task is worse than a bad edge.
/** @typedef {import('../types/tasks').Task} Task */
/** @typedef {import('../types/tasks').TaskStatus} TaskStatus */

/** @type {Readonly<Record<TaskStatus, readonly TaskStatus[]>>} */
const TASK_TRANSITIONS = Object.freeze({
  planned: ['running', 'paused', 'cancelled'],
  running: ['paused', 'awaiting_confirm', 'awaiting_phone', 'done', 'failed', 'cancelled', 'interrupted'],
  paused: ['running', 'awaiting_confirm', 'cancelled'],
  awaiting_confirm: ['paused', 'done', 'failed', 'cancelled'],   // paused: question lost or declined; done/failed: the yes ran
  awaiting_phone: ['running', 'paused', 'failed', 'cancelled'],   // running: answered on the phone; paused: expired or paused by him; failed: declined
  interrupted: ['running', 'paused', 'awaiting_confirm', 'cancelled'],   // swept after a restart
  failed: ['running', 'cancelled'],   // replan runs it again
  done: [],
  cancelled: [],
});

const testRun = () => process.env.NODE_TEST_CONTEXT !== undefined || process.env.NODE_ENV === 'test';

/** @param {TaskStatus} from @param {TaskStatus} to */
const canTransition = (from, to) => from === to || !!TASK_TRANSITIONS[from]?.includes(to);

/**
 * @param {Pick<Task, 'id' | 'status'>} task
 * @param {TaskStatus} to
 * @param {string} [reason]  why, for the log and the error
 * @param {{ strict?: boolean, log?: (msg: string) => void }} [o]  strict defaults to "this is a test run"
 */
function setStatus(task, to, reason = '', { strict = testRun(), log = () => {} } = {}) {
  const from = task.status;
  if (!canTransition(from, to)) {
    const msg = `task ${task.id}: illegal status move ${from} -> ${to}${reason ? ` (${reason})` : ''}`;
    if (strict) throw new Error(msg);
    log(msg);
  }
  task.status = to;
  return task;
}

module.exports = { TASK_TRANSITIONS, canTransition, setStatus };
