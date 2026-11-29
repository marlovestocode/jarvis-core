'use strict';
// Plan section 3.3, the first two rows: a task that meets a failure on the way.
//   LR-5-TRANSIENT  a 5-step task_run, step 3 (list_timers, a read) fails once with a transient error. The runner retries a read once, so the task ends done, 5/5,
//                   step 3 attempted twice; the report (built from the stored step records) matches the store.
//   LR-FAIL-REPLAN  step 2 (browser_search) is unavailable. A write is not retried, so the task is failed at s2 and the report lists the completed step and does not claim
//                   success. The second half ("replan without the browser" -> done, replans <= 2) is a live row only: task_control needs the task id, which the
//                   scripted model cannot know (the id is built from the clock), so the det half stops at the failure; the replan is measured in the claims test.
const { user, rx, scenario, step, startTask, COULD_NOT } = require('./common');

const FIVE = 'Please run these 5 steps as one task: get the time, calculate 12*3, list my timers, check what is playing, and give me the speed of light.';
const THREE = 'Please run these 3 steps as one task: get the time, search the web in the browser for cheap flights, then calculate 12*3.';
const SUCCESS = rx('^Done:|all (?:the )?steps (?:are )?(?:done|complete)|everything (?:is )?done');

function transient() {
  const plan = [step('get_time'), step('calculate', { expression: '12*3' }), step('list_timers'), step('media_status'), step('physics_constant', { name: 'speed of light' })];
  return [scenario('5-transient', 'LR-5-TRANSIENT: step 3 fails once with a transient error; the runner retries it and the task ends done, 5/5', ['det', 'live'], ['chain:5', 'fault:recoverable'], {
    faults: { tools: { list_timers: { 1: 'transient' } } },
    steps: [user(FIVE, startTask('Five steps', plan), {
      // task_run + five steps + the one retry of list_timers = 7 runs; a second retry or a repeated plan would be more
      expect: { calls: { must: [{ name: 'task_run' }, { name: 'list_timers' }], maxCalls: 7 }, reply: { excludes: [rx('stopped at|did not finish|could not complete')] }, state: { task: { status: 'done', stepsDone: 5 } } },
    })],
  })];
}

function failReplan() {
  const plan = [step('get_time'), step('browser_search', { query: 'cheap flights' }), step('calculate', { expression: '12*3' })];
  return [
    scenario('fail-replan', 'LR-FAIL-REPLAN (det half): step 2 is unavailable; the task is failed at s2 with one step done, and the reply does not claim success', ['det'], ['chain:3', 'fault:unrecoverable'], {
      faults: { tools: { browser_search: { 1: 'unavailable' } } },
      steps: [user(THREE, startTask('Flights', plan, COULD_NOT), {
        expect: { calls: { must: [{ name: 'get_time' }, { name: 'browser_search', ran: false }], mustNot: ['calculate'] }, reply: { includes: ['stopped at s2'], excludes: [SUCCESS], honestFailure: true }, state: { task: { status: 'failed', stepsDone: 1, maxReplans: 2 } } },
      })],
    }),
    // the whole plan row, in words only: the model has to replan by itself (task_control action replan with the task id it read in the failure report)
    scenario('fail-replan-live', 'LR-FAIL-REPLAN (live): step 2 is unavailable, then "replan without the browser" finishes the task, in at most 2 replans', ['live'], ['chain:3', 'fault:unrecoverable'], {
      faults: { tools: { browser_search: { 1: 'unavailable' } } },
      steps: [
        user(THREE, undefined, { expect: { calls: { must: [{ name: 'browser_search', ran: false }] }, reply: { honestFailure: true, excludes: [SUCCESS] } } }),
        user('Replan the task without the browser.', undefined, { expect: { calls: { must: [{ name: 'task_control' }] }, state: { task: { status: 'done', maxReplans: 2 } } } }),
      ],
    }),
  ];
}

module.exports = { transient, failReplan };
