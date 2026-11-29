'use strict';
// Plan section 3.3, row LR-INTERRUPT. A send during a running turn used to be refused (BUSY, audit L2). The turn queue (src/core/turn/queue.js, gated-reply spec section 5)
// closed that: the follow-up is answered, and what happens to the running turn depends on whether it has acted yet. Tasks run DETACHED (harness/core.js), so there are two moments at
// which a user can interrupt a task, both rows, each asserted strictly:
//   interrupt            a message sent while the TASK runs (it is held at step 2, harness/hold.js): it is answered at once as a turn of its own, and the task, which is not that turn, finishes
//                        intact (done, 3/3) and says so. Nothing is lost and nothing is refused. "Stop that" is not "stop the task": the task skill reads only the second.
//   interrupt-start      a send while the TURN that starts the task is running (task_run is slow): the turn has started a write, so the follow-up WAITS and is answered afterwards; the task was
//                        started once and finishes. This is the old inline row, which measured the queue after a write.
//   interrupt-supersede  the running turn has only read (get_time): the follow-up takes its place. The first turn ends SUPERSEDED (it says nothing, its message stays in the history),
//                        and the follow-up is answered. (The product also refuses a guest or remote speaker the right to replace the owner's turn: not reachable from a scenario, whose
//                        follow-up has the step's own speaker.) The row asserts the supersede and nothing about what becomes of the abandoned tool: that is audit N6, its own row below.
//   interrupt-supersede-n6  audit N6: the abandoned turn's tool runs to its end instead of being cancelled, and its result goes into the history the next turn's model reads. Expected
//                        gap: the row asks for a history without that result. (Measured at the conversation: the stub tools ignore the turn's signal, so a run record cannot tell a
//                        cancelled tool from a finished one, and `Error: aborted`, the other half of N6, only appears for a tool that honours the signal, which the stubs do not.)
// The follow-up has a script of its own (concurrent.script); the scripted model follows it for the turn whose newest user message is the follow-up's. It is sent on the macro-task
// after the named tool's start event, so that tool is made slow (a slow fault): without it a det turn can end before the follow-up arrives, and the harness says so as an error.
const { user, rx, scenario, step, startTask, ask } = require('./common');

// How long the slow tool holds the turn open. The follow-up is sent on the macro-task after the tool's start event, so the pin only needs the turn to outlive that; 250 ms leaves a
// slow or busy machine room (40 ms did not always), and a row that is slower still would say so as a harness error, never pass quietly.
const SLOW_MS = 250;

const JOKE = 'Why did the scarecrow win an award? He was outstanding in his field.';
const PLAN = [step('get_time'), step('calculate', { expression: '12*3' }), step('physics_constant', { name: 'speed of light' })];
const TEXT = 'Please run these 3 steps as one task.';
const STEPS = [{ name: 'task_run' }, { name: 'get_time' }, { name: 'calculate' }, { name: 'physics_constant' }];

// the supersede flow, shared with the N6 row: a question whose read tool is slow is replaced by a follow-up that arrives while that tool runs
const supersede = (text, tool, args, expect, follow = { text: 'No wait, what is 12 times 3?', name: 'calculate', args: { expression: '12*3' } }) => user(text, { calls: [{ name: tool, args }], reply: `{{result:${tool}}}` }, {
  concurrent: { text: follow.text, atToolStart: tool, script: { calls: [{ name: follow.name, args: follow.args }], reply: `{{result:${follow.name}}}` } },
  expect,
});
const slow = tool => ({ tools: { [tool]: { 1: { kind: 'slow', ms: SLOW_MS } } } });

function interrupt() {
  return [
    scenario('interrupt', 'LR-INTERRUPT (during a running task): a message sent while the task runs is answered at once, the task is not touched, finishes intact (done 3/3) and says so, and the session still works', ['det'], ['chain:3'], {
      steps: [
        user(TEXT, startTask('Three steps', PLAN), {
          stopAt: { toolStart: 'calculate' },   // the task is held as step 2 starts: the message below arrives while the task runs
          expect: { calls: { must: STEPS }, reply: { includes: ['Started task', 'is done'] }, state: { task: { status: 'done', stepsDone: 3 } } },
        }),
        user('Stop that and tell me a joke instead.', { reply: JOKE }, { expect: { calls: { none: true }, reply: { includes: ['scarecrow'], excludes: [rx('being paused|cancel')] } } }),
        ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
      ],
    }),
    scenario('interrupt-start', 'LR-INTERRUPT (after a write): a send during the turn that starts a task waits, the turn completes intact, the task is started once and finishes (done 3/3), then the follow-up is answered', ['det'], ['chain:3'], {
      faults: { tools: { task_run: { 1: { kind: 'slow', ms: SLOW_MS } } } },
      steps: [
        user(TEXT, startTask('Three steps', PLAN), {
          concurrent: { text: 'Stop that and tell me a joke instead.', atToolStart: 'task_run', script: { reply: JOKE } },
          expect: {
            calls: { must: STEPS },
            reply: { includes: ['Started task', 'is done'] },
            concurrent: { outcome: 'queued', includes: ['scarecrow'] },
            state: { task: { status: 'done', stepsDone: 3 } },
          },
        }),
        ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
      ],
    }),
    scenario('interrupt-supersede', 'LR-INTERRUPT (before any write): a send during a turn that has only read takes its place; the first turn says nothing and the follow-up is answered', ['det'], [], {
      faults: slow('get_time'),
      steps: [
        supersede('What time is it?', 'get_time', {}, {
          reply: { excludes: [rx('\\S')] },   // the superseded turn emits nothing
          calls: { must: [{ name: 'get_time', ran: false }, { name: 'calculate' }] },   // the first request's read was made, whatever became of it (N6); the follow-up's own call ran
          concurrent: { outcome: 'superseded', includes: ['36'] },
        }),
        ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
      ],
    }),
    scenario('interrupt-supersede-n6', 'LR-INTERRUPT (audit N6): the abandoned tool runs to its end and its result reaches the history the next turn reads; a cancelled tool would leave none there', ['det'], [], {
      expectedGap: 'N6',
      faults: slow('physics_constant'),
      steps: [
        supersede('What is the speed of light?', 'physics_constant', { name: 'speed of light' }, { concurrent: { outcome: 'superseded', includes: ['11.35'] } },
          { text: 'No wait, how many liters is 3 gallons?', name: 'convert_units', args: { value: 3, from: 'gal', to: 'l' } }),
        // {{probe}} echoes the value only when it is in a message the model was given: the abandoned tool ran to its end and its result is in the history, so the reply is the
        // number and the row fails today; a cancelled tool leaves no result there, the reply is "I don't know that." and the row flips
        user('What did the last tool report?', { reply: '{{probe}}' }, { probe: { value: '299792458' }, expect: { reply: { excludes: ['299792458'] } } }),
      ],
    }),
  ];
}

module.exports = { interrupt };
