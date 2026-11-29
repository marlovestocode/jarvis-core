'use strict';
// Plan section 3.3, row LR-INTERRUPT. A send during a running turn used to be refused (BUSY, audit L2). The turn queue (src/core/turn/queue.js, gated-reply spec section 5)
// closed that: the follow-up is answered, and what happens to the running turn depends on whether it has acted yet. Both halves are rows, each asserted strictly:
//   interrupt            the running turn has started a write (task_run), so it cannot be cancelled: the follow-up WAITS, the task finishes intact (done, 3/3), and the follow-up is
//                        answered as a turn of its own afterwards. Nothing is lost and nothing is refused.
//   interrupt-supersede  the running turn has only read (get_time): the follow-up takes its place. The first turn ends SUPERSEDED (it says nothing, its message stays in the history),
//                        and the follow-up is answered. (The product also refuses a guest or remote speaker the right to replace the owner's turn: not reachable from a scenario, whose
//                        follow-up has the step's own speaker.)
// The follow-up has a script of its own (concurrent.script); the scripted model follows it for the turn whose newest user message is the follow-up's. It is sent on the macro-task
// after the named tool's start event, so that tool is made slow (a slow fault): without it a det turn can end before the follow-up arrives, and the harness says so as an error.
const { user, rx, scenario, step, startTask, ask } = require('./common');

const JOKE = 'Why did the scarecrow win an award? He was outstanding in his field.';

function interrupt() {
  const plan = [step('get_time'), step('calculate', { expression: '12*3' }), step('physics_constant', { name: 'speed of light' })];
  return [
    scenario('interrupt', 'LR-INTERRUPT (after a write): a send during a running task turn waits, the first turn completes intact (task done 3/3), the follow-up is then answered, and the session still works', ['det'], ['chain:3'], {
      faults: { tools: { calculate: { 1: { kind: 'slow', ms: 40 } } } },
      steps: [
        user('Please run these 3 steps as one task.', startTask('Three steps', plan), {
          concurrent: { text: 'Stop that and tell me a joke instead.', atToolStart: 'calculate', script: { reply: JOKE } },
          expect: {
            calls: { must: [{ name: 'get_time' }, { name: 'calculate' }, { name: 'physics_constant' }] },
            reply: { includes: ['Done: 3/3'] },
            concurrent: { outcome: 'queued', includes: ['scarecrow'] },
            state: { task: { status: 'done', stepsDone: 3 } },
          },
        }),
        ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
      ],
    }),
    scenario('interrupt-supersede', 'LR-INTERRUPT (before any write): a send during a turn that has only read takes its place; the first turn says nothing and the follow-up is answered', ['det'], [], {
      faults: { tools: { get_time: { 1: { kind: 'slow', ms: 40 } } } },
      steps: [
        user('What time is it?', { calls: [{ name: 'get_time' }], reply: '{{result:get_time}}' }, {
          concurrent: { text: 'No wait, what is 12 times 3?', atToolStart: 'get_time', script: { calls: [{ name: 'calculate', args: { expression: '12*3' } }], reply: '{{result:calculate}}' } },
          expect: {
            reply: { excludes: [rx('\\S')] },   // the superseded turn emits nothing
            calls: { must: [{ name: 'get_time' }, { name: 'calculate' }] },   // the abandoned read still finishes (a tool is not cancelled), its result is dropped
            concurrent: { outcome: 'superseded', includes: ['36'] },
          },
        }),
        ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
      ],
    }),
  ];
}

module.exports = { interrupt };
