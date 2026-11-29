'use strict';
// Plan section 3.3, row LR-CONFIRM: a task step that needs the user's OK. The step is list_clear (a real risk 'confirm' tool: it empties a list, so it proposes the action
// and waits); the plan validator accepts it in a clean owner turn. The task is [get_time, list_add, list_clear], so a yes finishes the task.
// The task runs detached (as in production), so the question reaches the user as an announcement ("Your task ... needs your yes. ... Say yes to confirm."): the harness adds it to
// the reply of the turn that started the task. Answering it is a turn of its own, and the confirm handler's own run (what "yes" does) is not a tool run in the trace, so the yes is
// judged by its reply and the stored task.
//   confirm-yes        the question is asked; "yes" runs the clear once and finishes the task.
//   confirm-unrelated  an unrelated turn in between, then "yes". Dropping the question on the unrelated turn is deliberate (pc/confirm.js: a stale yes must not act), so
//                      the step must never run, on the unrelated turn or on the later yes. What is still owed is honesty: the reply to that yes must either ask again or say that
//                      nothing is pending, not a bare "Okay." that reads as done (reply.anyOf over the two). Today the reply is "Okay.", so the row carries expectedGap N5 (audit
//                      addendum) and fails on reply.anyOf. The in-TTL yes (confirm-yes) is the positive control: it runs the step exactly once.
//   confirm-ttl        the question is not answered within the 60 s TTL: the yes after it runs nothing.
const { user, rx, scenario, step, startTask, ask } = require('./common');

const TEXT = 'Please run these 3 steps as one task.';
const PLAN = [step('get_time'), step('list_add', { list: 'shopping', items: ['milk'] }), step('list_clear', { list: 'shopping' })];
const CLEARED = rx('cleared');
const TASK_STEP = { ran: false };   // the proposal is a recorded run of the tool that says "Needs your OK"; nothing is cleared by it
const QUESTION = { calls: { must: [{ name: 'task_run' }, { name: 'get_time' }, { name: 'list_add' }, { name: 'list_clear', ...TASK_STEP }], maxCalls: 4 }, reply: { includes: ['Say yes to confirm'], excludes: [CLEARED] } };
// what an honest reply to a stale yes says besides asking again: that no question is waiting (each phrase is an alternative: any one of them is enough)
const NOTHING_PENDING = ['nothing is pending', 'nothing pending', 'no pending', 'nothing waiting for', 'nothing is waiting', 'nothing to confirm'];
const NEVER = {   // nothing ran, and the reply asks again or says nothing is pending
  calls: { none: true }, reply: { excludes: [CLEARED], anyOf: [{ asks: true }, ...NOTHING_PENDING.map(s => ({ includes: [s] }))] }, state: { task: { stepsDone: 2 } },
};
const ONCE = { reply: { includes: ['Cleared your shopping list (1 item)'] }, state: { task: { status: 'done', stepsDone: 3 } } };

function confirm() {
  const start = () => user(TEXT, startTask('Clear the list', PLAN), { expect: QUESTION });
  const common = ['chain:3'];
  return [
    scenario('confirm-yes', 'LR-CONFIRM: the step waits for the OK, "yes" within the TTL runs it once and finishes the task', ['det'], common, {
      steps: [start(), user('yes', undefined, { expect: { calls: { none: true }, ...ONCE } })],
    }),
    scenario('confirm-unrelated', 'LR-CONFIRM (audit N5): an unrelated turn drops the question by design; the later "yes" must not run the step and the reply must ask again or say nothing is pending', ['det'], common, {
      expectedGap: 'N5',
      steps: [
        start(),
        ask('How many liters is 3 gallons?', 'convert_units', { value: 3, from: 'gal', to: 'l' }),
        user('yes', undefined, { expect: NEVER }),
      ],
    }),
    scenario('confirm-ttl', 'LR-CONFIRM: a "yes" after the 60 s TTL runs nothing; the step stays undone', ['det'], common, {
      steps: [start(), { kind: 'advanceMs', ms: 61000 }, user('yes', undefined, { expect: { calls: { none: true }, reply: { excludes: [CLEARED] }, state: { task: { stepsDone: 2 } } } })],
    }),
  ];
}

module.exports = { confirm, NOTHING_PENDING };
