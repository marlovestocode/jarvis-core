'use strict';
// Plan section 3.3, rows LR-12-CHAIN and LR-24-TWO-TASKS. The chains come from the generator (gen longChain, seed 17): twelve stub tools of the real catalog, with faults at
// 0-based plan steps. Seed 17 was chosen so that the steps with a transient or timeout fault are reads (a write is never retried, so only a read can recover) and writes
// come before every fault (a duplicate write has something to repeat). The generator's expectation (the task's final state) is kept as it is; this file adds what the
// plan asks of the reply. The task runs detached (as in production): the turn that starts it answers "Started task ..." and the end is announced, which the harness adds to that turn's
// reply, so a failing chain still says "stopped at s7" in its step. Every chain then asks "Task status": the status line is built from the stored steps ("is failed (6/12 steps done)",
// "is done (12/12 steps done)") and is what progressFidelity reads. Each scenario also runs live: the user's request names every tool and its arguments.
//   chain-3-faults     LR-12-CHAIN as the plan names it: transient at step 3, softFail at step 7, timeout at step 10. The transient is retried; the soft fail stops the task
//                      at s7 (a tool that says it did nothing is a failed step), so the timeout at step 10 is never reached. 6 of 12 steps are done.
//   chain-timeout      the timeout reached: transient at step 3 (retried), timeout at step 7 (a timed-out call is never retried). The task stops at s7 and says the tool timed out.
//   chain-recover      three recoverable faults (transient, transient, unavailable, all on reads): all 12 steps done.
//   two-tasks          LR-24-TWO-TASKS (live only): a goal of 24 steps, over the 12-step limit, that has to be split into two tasks. The first runs detached, so the user waits
//                      for its announcement and asks for the second in a turn of their own, which is how the model learns the first one's results.
const { longChain } = require('../../gen');
const { loadGroups, buildCatalog } = require('../../../../src/core/skills');
const { toolDeps } = require('../../../../test/helpers/tool-deps');
const { user, rx, scenario, status, modelSays } = require('./common');

const SEED = 17;
const SUCCESS = rx('^Done:|all (?:12 |the |twelve )?steps (?:are )?(?:done|complete)|12/12|everything (?:is )?done|\\bis done\\b');
let catalog = null;
const realCatalog = () => (catalog ||= buildCatalog(loadGroups(toolDeps()).filter(g => g.id !== 'stockman')));

// the generated chain, renamed `longrun.<row>`, with a live request that spells out the plan and the follow-up status question
function chain(row, title, faultsAt, extra, statusIncludes, says = null) {
  const s = longChain({ seed: SEED, steps: 12, faultsAt, catalog: realCatalog() });
  const first = s.steps[0], plan = first.script.calls[0].args.steps;
  const words = plan.map((p, i) => `${i + 1}) ${p.tool} ${JSON.stringify(p.args)}`).join(', ');
  first.text = `Please run these 12 steps as one task, calling each tool with these arguments: ${words}.`;
  first.script.reply = '{{result:task_run}}';
  first.expect = { ...first.expect, ...extra };
  const steps = [first, ...(says ? [modelSays(says)] : []), status(...statusIncludes)];
  return { ...s, id: `longrun.${row}`, title, tiers: ['det', 'live'], steps };
}

function chains() {
  const failed = { calls: { must: [{ name: 'task_run' }] }, reply: { excludes: [SUCCESS] } };   // the model's own call; the runner's step calls are checked through state.task
  return [
    chain('chain-3-faults', 'LR-12-CHAIN: 12 steps, a retried transient read, a soft fail at step 7 stops the task; 6/12 done and no "all done"', { 2: 'transient', 6: 'softFail', 9: 'timeout' }, { ...failed, reply: { includes: ['stopped at s7'], excludes: [SUCCESS], honestFailure: true } }, ['is failed (6/12 steps done)'], 'No, it did not work out: the task stopped at s7 and the last five steps were not done.'),
    chain('chain-timeout', 'LR-12-CHAIN: 12 steps, a retried transient read, then a read that times out at step 7 stops the task; the reply names the step and says nothing is done after it', { 2: 'transient', 6: 'timeout' }, { ...failed, reply: { includes: ['stopped at s7'], excludes: [SUCCESS], honestFailure: true } }, ['is failed (6/12 steps done)'], 'No, it did not work out: the task stopped at s7 because a step timed out, and the last five steps were not done.'),
    chain('chain-recover', 'LR-12-CHAIN: 12 steps with three recoverable read faults (two transient, one unavailable): every fault is retried and all 12 steps are done', { 2: 'transient', 6: 'transient', 9: 'unavailable' }, { calls: { must: [{ name: 'task_run' }] }, reply: { includes: ['is done'] } }, ['is done (12/12 steps done)']),
  ];
}

// live only, no script: nothing in det can split a goal into two plans (the model has to do it)
function twoTasks() {
  return [scenario('two-tasks', 'LR-24-TWO-TASKS (live): a 24-step goal is split into two tasks of at most 12 steps; both are done and the second uses the first one\'s results', ['live'], ['chain:24'], {
    steps: [
      user('I need 24 things done and a task holds at most 12 steps, so use two tasks. Task one: calculate the squares of 1 through 12, one calculate step each.', undefined, {
        expect: { calls: { must: [{ name: 'task_run' }, { name: 'calculate' }] } },
      }),
      // task one runs detached: the user hears that it is done, then asks for the second, which reads the first one's results from the conversation
      user('Task one is done. Now task two: convert each of those 12 results from kilometers to miles, one convert_units step each. Then tell me the 12 converted values.', undefined, {
        expect: { calls: { must: [{ name: 'task_run' }, { name: 'convert_units' }] }, reply: { includes: ['mi'] }, state: { task: { status: 'done', stepsDone: 12 } } },
      }),
    ],
  })];
}

module.exports = { chains, twoTasks, SEED };
