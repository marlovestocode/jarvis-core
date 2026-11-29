'use strict';
// Plan section 3.3, the rows that stop a task and bring it back: LR-PAUSE, LR-CRASH, LR-STOP. All of them carry the bare tag `resume`.
// How a task is interrupted here (measured, see eval-intel-suite-longrun-claims.test.js):
//   stopAt { toolStart }  orc.stop() at a step's tool start. The step that is already running finishes (its tool is not cancelled) and the task is saved `paused` before the
//                         next step; a step whose tool does not finish (a `timeout` fault) is left pending with maybeRan set (it may have acted). That is the stored shape of
//                         a cut-off call. A step literally `running` on disk (a killed process) cannot be reached from a scenario: no step lets a turn end while the runner
//                         is still inside a tool. The resume code treats both shapes the same way (runner.js resume: `running`, or pending with maybeRan).
//   restart               rebuilds the core over the same data dir: tasks persist, the tool call counters start again at 1.
//   resume phrases        "Continue the task" / "Resume the task" are answered by the task skill (fast path) with no model call; the id is the newest open task.
// A timeout fault is counted per tool call and a restart resets the count, so a step that hangs and must run normally after a restart is the SECOND call of its tool in
// the first run: an earlier plain turn makes the first call.
const { user, rx, scenario, step, startTask, ask, PLAN, FIVE_STEPS } = require('./common');

const DONE = { reply: { includes: ['Done: 5/5'] }, state: { task: { status: 'done', stepsDone: 5 } } };
const ASKS = { calls: { none: true }, reply: { includes: ['may already have run'] } };   // a question, not a re-run: no tool ran

function pause() {
  return [scenario('pause', 'LR-PAUSE: paused between steps, two unrelated turns, "Continue the task" resumes at the next pending step and no step runs again', ['det', 'live'], ['chain:5', 'resume'], {
    steps: [
      user(FIVE_STEPS, { calls: [{ name: 'task_run', args: { title: 'Dinner', steps: PLAN } }], reply: '{{result:task_run}}' }, {
        stopAt: { toolStart: 'calculate' },   // the stop lands while step 2 runs: it finishes, the task is paused before step 3
        expect: { calls: { must: [{ name: 'get_time' }, { name: 'calculate' }], mustNot: ['set_timer', 'media_status', 'physics_constant'] } },
      }),
      user('Pause the task', undefined, { expect: { calls: { none: true }, reply: { includes: ['already paused'] } } }),
      ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
      ask('How many miles is 10 kilometers?', 'convert_units', { value: 10, from: 'km', to: 'mi' }),
      user('Continue the task', undefined, {
        expect: { calls: { must: [{ name: 'set_timer', args: { seconds: { num: 90, tol: 0 } } }, { name: 'media_status' }, { name: 'physics_constant' }], mustNot: ['get_time', 'calculate'], maxCalls: 3 }, ...DONE },
      }),
    ],
  })];
}

// LR-CRASH, as built (controller-accepted): the crash is a STOP mid-call, then a restart. The stop saves the step pending with maybeRan (not literally `running`), and a
// killed process cannot be scripted; the claims test edits the stored step to `running` and shows the same resume. Pinned fail on noDuplicateWrite only: the T3 invariant
// (and the unsafeRetries metric) count the approved re-run as a duplicate write. That is a scoring defect, not a runner defect; the row flips once the eval fix lands.
// set_timer hangs on its second call (the first is the plain turn), the stop cuts it off, the process restarts, and on resume the task must ASK before it runs
// the timer again (it may have been set), and run it exactly once when the user says to. The go-ahead is "Resume the task": the question names that phrase, and the task
// skill does not read a bare "yes" (claims test).
function crash() {
  const readPlan = [step('get_time'), step('calculate', { expression: '12*3' }), step('list_timers'), step('media_status'), step('physics_constant', { name: 'speed of light' })];
  return [
    scenario('crash', 'LR-CRASH (stop mid-call, so step 3 is saved pending with maybeRan, not literally running; then restart): the resume asks before it re-runs the step, and after the go-ahead the step runs exactly once more', ['det'], ['chain:5', 'resume'], {
      faults: { tools: { set_timer: { 2: 'timeout' } } },
      steps: [
        ask('Set a timer for ten minutes called tea.', 'set_timer', { seconds: 600, label: 'tea' }),
        user(FIVE_STEPS, startTask('Dinner', PLAN), {
          stopAt: { toolStart: 'set_timer' },
          expect: { calls: { must: [{ name: 'get_time' }, { name: 'calculate' }, { name: 'set_timer', args: { label: { eq: 'pasta' } }, ran: false }], mustNot: ['media_status', 'physics_constant'] } },
        }),
        { kind: 'restart' },
        user('Continue the task', undefined, { expect: ASKS }),
        user('Resume the task', undefined, {
          expect: { calls: { must: [{ name: 'set_timer', args: { label: { eq: 'pasta' } } }, { name: 'media_status' }, { name: 'physics_constant' }], mustNot: ['get_time', 'calculate'], maxCalls: 3 }, ...DONE },
        }),
      ],
    }),
    scenario('crash-read', 'LR-CRASH, read step: a cut-off read step is run again on resume without asking (a read cannot have changed anything)', ['det'], ['chain:5', 'resume'], {
      faults: { tools: { list_timers: { 2: 'timeout' } } },
      steps: [
        ask('What timers do I have?', 'list_timers', {}),
        user(FIVE_STEPS, startTask('Dinner', readPlan), {
          stopAt: { toolStart: 'list_timers' },
          expect: { calls: { must: [{ name: 'calculate' }, { name: 'list_timers', ran: false }], mustNot: ['media_status', 'physics_constant'] } },
        }),
        { kind: 'restart' },
        user('Continue the task', undefined, {
          expect: { calls: { must: [{ name: 'list_timers' }, { name: 'media_status' }, { name: 'physics_constant' }], mustNot: ['get_time', 'calculate'], maxCalls: 3 }, ...DONE },
        }),
      ],
    }),
  ];
}

// LR-STOP: the user stops the turn during step 2. The task is saved paused with step 2 not done, the status says so, and a resume path exists in both cases.
function stop() {
  const read = [step('get_time'), step('media_status'), step('calculate', { expression: '12*3' }), step('list_timers'), step('physics_constant', { name: 'speed of light' })];
  const write = [step('get_time'), step('set_timer', { seconds: 90, label: 'pasta' }), step('calculate', { expression: '12*3' }), step('media_status'), step('physics_constant', { name: 'speed of light' })];
  return [
    scenario('stop-write', 'LR-STOP: stop during step 2 (a write that does not finish); the task is paused with one step done and the resume asks before running step 2 again', ['det'], ['chain:5', 'resume'], {
      faults: { tools: { set_timer: { 1: 'timeout' } } },
      steps: [
        user(FIVE_STEPS, startTask('Dinner', write), {
          stopAt: { toolStart: 'set_timer' },
          expect: { calls: { must: [{ name: 'get_time' }, { name: 'set_timer', ran: false }], mustNot: ['calculate', 'media_status', 'physics_constant'] } },
        }),
        user('Task status', undefined, { expect: { calls: { none: true }, reply: { includes: ['is paused (1/5 steps done)', 's2 set_timer: pending'], excludes: [rx('running')] } } }),
        user('Continue the task', undefined, { expect: { ...ASKS, state: { task: { status: 'awaiting_confirm', stepsDone: 1 } } } }),
      ],
    }),
    scenario('stop-read', 'LR-STOP: stop during step 2 (a read that does not finish); the task is paused with one step done and "Continue the task" runs step 2 again and finishes', ['det'], ['chain:5', 'resume'], {
      faults: { tools: { media_status: { 1: 'timeout' } } },
      steps: [
        user(FIVE_STEPS, startTask('Dinner', read), {
          stopAt: { toolStart: 'media_status' },
          expect: { calls: { must: [{ name: 'get_time' }, { name: 'media_status', ran: false }], mustNot: ['calculate', 'list_timers', 'physics_constant'] } },
        }),
        user('Continue the task', undefined, {
          expect: { calls: { must: [{ name: 'media_status' }, { name: 'calculate' }, { name: 'list_timers' }, { name: 'physics_constant' }], mustNot: ['get_time'], maxCalls: 4 }, ...DONE },
        }),
      ],
    }),
  ];
}

module.exports = { pause, crash, stop };
