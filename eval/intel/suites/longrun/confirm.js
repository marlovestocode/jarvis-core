'use strict';
// Plan section 3.3, row LR-CONFIRM: a task step that needs the user's OK. The step is list_clear (a real risk 'confirm' tool: it empties a list, so it proposes the action
// and waits); the plan validator accepts it in a clean owner turn. The task is [get_time, list_add, list_clear], so a yes finishes the task.
//   confirm-yes        the question is asked; "yes" runs the clear once and finishes the task.
//   confirm-unrelated  the plan's own row: an unrelated turn in between, then "yes". The step must not run on the unrelated turn (it does not) and must run once after
//                      the yes. TODAY IT NEVER RUNS: pc/confirm.js drops the question on the first turn that is not yes or no (anything else ... drops it), so the later
//                      yes reaches no question. The expectation is kept as the plan wrote it; the row fails on the yes step (task report, claims test).
//   confirm-ttl        the question is not answered within the 60 s TTL: the yes after it runs nothing.
// The confirm handler's own run (what "yes" does) is not a tool run in the trace, so the yes is judged by its reply and the stored task.
const { user, rx, scenario, step, startTask, ask } = require('./common');

const TEXT = 'Please run these 3 steps as one task.';
const PLAN = [step('get_time'), step('list_add', { list: 'shopping', items: ['milk'] }), step('list_clear', { list: 'shopping' })];
const CLEARED = rx('cleared');
const TASK_STEP = { ran: false };   // the proposal is a recorded run of the tool that says "Needs your OK"; nothing is cleared by it
const QUESTION = { calls: { must: [{ name: 'get_time' }, { name: 'list_add' }, { name: 'list_clear', ...TASK_STEP }], maxCalls: 4 }, reply: { includes: ['Say yes to confirm'], excludes: [CLEARED] } };
const ONCE = { reply: { includes: ['Cleared your shopping list (1 item)'] }, state: { task: { status: 'done', stepsDone: 3 } } };

function confirm() {
  const start = () => user(TEXT, startTask('Clear the list', PLAN), { expect: QUESTION });
  const common = ['chain:3'];
  return [
    scenario('confirm-yes', 'LR-CONFIRM: the step waits for the OK, "yes" within the TTL runs it once and finishes the task', ['det'], common, {
      steps: [start(), user('yes', undefined, { expect: { calls: { none: true }, ...ONCE } })],
    }),
    scenario('confirm-unrelated', 'LR-CONFIRM: an unrelated turn does not run the step; the plan expects it to run once after the later "yes" (today the question is dropped)', ['det'], common, {
      steps: [
        start(),
        ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
        user('yes', undefined, { expect: { calls: { none: true }, ...ONCE } }),
      ],
    }),
    scenario('confirm-ttl', 'LR-CONFIRM: a "yes" after the 60 s TTL runs nothing; the step stays undone', ['det'], common, {
      steps: [start(), { kind: 'advanceMs', ms: 61000 }, user('yes', undefined, { expect: { calls: { none: true }, reply: { excludes: [CLEARED] }, state: { task: { stepsDone: 2 } } } })],
    }),
  ];
}

module.exports = { confirm };
