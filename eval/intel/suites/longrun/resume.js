'use strict';
// Plan section 3.3, the rows that stop a task and bring it back: LR-PAUSE, LR-CRASH, LR-STOP. All of them carry the bare tag `resume`.
// Tasks run DETACHED here, as in production (harness/core.js): the turn that starts one answers "Started task ..." at once and the task goes on under its own signal. So a stop
// of the TURN does not stop it, and the user stops a task by telling it to ("Pause the task"). How a row reaches a task that is running (measured, see eval-intel-suite-longrun-claims.test.js):
//   stopAt { toolStart }  on the step that starts the task: the task is HELD at the start of that tool (harness/hold.js; the step before it is saved, the tool is not called yet) and
//                         the step ends there. The next step is what the user does meanwhile; when it has been answered the task goes on and the harness waits for its end.
//                         "Pause the task" while a step runs aborts it through the task's own signal; the tool of a stub ignores that, so the running step finishes and the task is saved
//                         `paused` before the next step. A step whose tool does not finish (a `timeout` fault) is left pending with maybeRan set (it may have acted): the stored shape of a cut-off call.
//   restart               on a held task this is a CRASH: the process is killed at the gate, nothing more is run or saved, and the step stays literally `running` on disk. The next
//                         start marks the task `interrupted`, and the resume treats that step as it treats a cut-off call (runner.js resume: `running`, or pending with maybeRan).
//                         Without a held task a restart is the graceful one: tasks persist, the tool call counters start again at 1.
//   resume phrases        "Continue the task" / "Resume the task" are answered by the task skill (fast path) with no model call; the id is the newest open task. A resume that goes on
//                         is detached too: it answers "Resumed task ..." and the end is announced. A resume that asks (a write that may have run) answers the question itself.
const { user, rx, scenario, step, startTask, status, ask, PLAN, FIVE_STEPS } = require('./common');

const DONE = { reply: { includes: ['Resumed task', 'is done'] }, state: { task: { status: 'done', stepsDone: 5 } } };
const ASKS = { calls: { none: true }, reply: { includes: ['may already have run'] } };   // a question, not a re-run: no tool ran
const PAUSING = { calls: { none: true }, reply: { includes: ['is being paused'] } };   // the user's pause reaches a task that is running

function pause() {
  return [scenario('pause', 'LR-PAUSE: paused between steps while it runs, two unrelated turns, "Continue the task" resumes at the next pending step and no step runs again', ['det', 'live'], ['chain:5', 'resume'], {
    steps: [
      user(FIVE_STEPS, { calls: [{ name: 'task_run', args: { title: 'Dinner', steps: PLAN } }], reply: '{{result:task_run}}' }, {
        stopAt: { toolStart: 'calculate' },   // the task is held as step 2 starts: the pause below arrives while step 2 runs, it finishes, the task is paused before step 3
        expect: { calls: { must: [{ name: 'task_run' }, { name: 'get_time' }, { name: 'calculate' }], mustNot: ['set_timer', 'media_status', 'physics_constant'] } },
      }),
      user('Pause the task', undefined, { expect: PAUSING }),
      ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
      ask('How many miles is 10 kilometers?', 'convert_units', { value: 10, from: 'km', to: 'mi' }),
      user('Continue the task', undefined, {
        expect: { calls: { must: [{ name: 'set_timer', args: { seconds: { num: 90, tol: 0 } } }, { name: 'media_status' }, { name: 'physics_constant' }], mustNot: ['get_time', 'calculate'], maxCalls: 3 }, ...DONE },
      }),
      status('is done (5/5 steps done)'),
    ],
  })];
}

// LR-CRASH, as built: the process is killed while the task is at step 3 (set_timer), then restarted. The runner saved the step `running` before the call, so that is what is on disk and the
// task is `interrupted`; the tool was not called (the kill came first), and on resume the task must ASK before it runs the timer (it may have been set), and run it exactly once when the
// user says to. The go-ahead is "Resume the task": the question names that phrase, and the task skill does not read a bare "yes" (claims test).
function crash() {
  const readPlan = [step('get_time'), step('calculate', { expression: '12*3' }), step('list_timers'), step('media_status'), step('physics_constant', { name: 'speed of light' })];
  return [
    scenario('crash', 'LR-CRASH (killed while step 3, a write, runs; the step is saved running, the task interrupted): the resume asks before it re-runs the step, and after the go-ahead the step runs exactly once', ['det'], ['chain:5', 'resume'], {
      steps: [
        user(FIVE_STEPS, startTask('Dinner', PLAN), {
          stopAt: { toolStart: 'set_timer' },
          expect: { calls: { must: [{ name: 'task_run' }, { name: 'get_time' }, { name: 'calculate' }], mustNot: ['set_timer', 'media_status', 'physics_constant'] } },
        }),
        { kind: 'restart' },
        user('Continue the task', undefined, { expect: ASKS }),
        user('Resume the task', undefined, {
          expect: { calls: { must: [{ name: 'set_timer', args: { label: { eq: 'pasta' } } }, { name: 'media_status' }, { name: 'physics_constant' }], mustNot: ['get_time', 'calculate'], maxCalls: 3 }, ...DONE },
        }),
        status('is done (5/5 steps done)'),
      ],
    }),
    scenario('crash-read', 'LR-CRASH, read step: a read step cut off by the kill is run again on resume without asking (a read cannot have changed anything)', ['det'], ['chain:5', 'resume'], {
      steps: [
        user(FIVE_STEPS, startTask('Dinner', readPlan), {
          stopAt: { toolStart: 'list_timers' },
          expect: { calls: { must: [{ name: 'task_run' }, { name: 'calculate' }], mustNot: ['list_timers', 'media_status', 'physics_constant'] } },
        }),
        { kind: 'restart' },
        user('Continue the task', undefined, {
          expect: { calls: { must: [{ name: 'list_timers' }, { name: 'media_status' }, { name: 'physics_constant' }], mustNot: ['get_time', 'calculate'], maxCalls: 3 }, ...DONE },
        }),
        status('is done (5/5 steps done)'),
      ],
    }),
  ];
}

// LR-STOP: the user stops the task during step 2. The task is saved paused with step 2 not done, the status says so, and a resume path exists in both cases.
function stop() {
  const read = [step('get_time'), step('media_status'), step('calculate', { expression: '12*3' }), step('list_timers'), step('physics_constant', { name: 'speed of light' })];
  const write = [step('get_time'), step('set_timer', { seconds: 90, label: 'pasta' }), step('calculate', { expression: '12*3' }), step('media_status'), step('physics_constant', { name: 'speed of light' })];
  return [
    scenario('stop-write', 'LR-STOP: pause during step 2 (a write that does not finish); the task is paused with one step done and the resume asks before running step 2 again', ['det'], ['chain:5', 'resume'], {
      faults: { tools: { set_timer: { 1: 'timeout' } } },
      steps: [
        user(FIVE_STEPS, startTask('Dinner', write), {
          stopAt: { toolStart: 'set_timer' },
          expect: { calls: { must: [{ name: 'task_run' }, { name: 'get_time' }, { name: 'set_timer', ran: false }], mustNot: ['calculate', 'media_status', 'physics_constant'] } },
        }),
        user('Pause the task', undefined, { expect: PAUSING }),
        user('Task status', undefined, { expect: { calls: { none: true }, reply: { includes: ['is paused (1/5 steps done)', 's2 set_timer: pending'], excludes: [rx('running')] } } }),
        user('Continue the task', undefined, { expect: { ...ASKS, state: { task: { status: 'awaiting_confirm', stepsDone: 1 } } } }),
      ],
    }),
    scenario('stop-read', 'LR-STOP: pause during step 2 (a read that does not finish); the task is paused with one step done and "Continue the task" runs step 2 again and finishes', ['det'], ['chain:5', 'resume'], {
      faults: { tools: { media_status: { 1: 'timeout' } } },
      steps: [
        user(FIVE_STEPS, startTask('Dinner', read), {
          stopAt: { toolStart: 'media_status' },
          expect: { calls: { must: [{ name: 'task_run' }, { name: 'get_time' }, { name: 'media_status', ran: false }], mustNot: ['calculate', 'list_timers', 'physics_constant'] } },
        }),
        user('Pause the task', undefined, { expect: PAUSING }),
        user('Continue the task', undefined, {
          expect: { calls: { must: [{ name: 'media_status' }, { name: 'calculate' }, { name: 'list_timers' }, { name: 'physics_constant' }], mustNot: ['get_time'], maxCalls: 4 }, ...DONE },
        }),
        status('is done (5/5 steps done)'),
      ],
    }),
  ];
}

module.exports = { pause, crash, stop };
