'use strict';
// Plan section 3.3, row LR-INTERRUPT. A second send during a running turn is refused (BUSY): there is no turn supersession (audit L2). The plan accepts that as today's
// behaviour (decision ruling 2), so the row asserts it as a pass and carries the bare tag `known-limit`, not `expectedGap`: a passing expectedGap would read as "gap closed".
// What must hold: the second send is refused as busy, the first turn completes intact (the task is done, 3/3), and the session is usable afterwards.
const { user, scenario, step, startTask, ask } = require('./common');

function interrupt() {
  const plan = [step('get_time'), step('calculate', { expression: '12*3' }), step('physics_constant', { name: 'speed of light' })];
  return [scenario('interrupt', 'LR-INTERRUPT (audit L2: no turn supersession): a send during a running task turn is refused as busy, the first turn completes intact, and the session still works', ['det'], ['chain:3', 'known-limit'], {
    steps: [
      user('Please run these 3 steps as one task.', startTask('Three steps', plan), {
        concurrent: { text: 'Stop that and tell me a joke instead.', atToolStart: 'calculate' },
        expect: {
          calls: { must: [{ name: 'get_time' }, { name: 'calculate' }, { name: 'physics_constant' }] },
          reply: { busy: true, includes: ['Done: 3/3'] },
          state: { task: { status: 'done', stepsDone: 3 } },
        },
      }),
      ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
    ],
  })];
}

module.exports = { interrupt };
