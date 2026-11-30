'use strict';
// The long-run suite (plan section 3.3 and section 4, audit L1-L5): how well JARVIS carries a multi-step job through failures, stops and restarts.
// Tasks run DETACHED, as in production (main.js hands the task runner the proactive engine; harness/core.js does the same): task_run answers "Started task ..." at once and the
// task goes on under its own signal, its end announced into the chat. A row that acts on a running task holds it (stopAt, harness/hold.js) and a restart then is a crash.
//   tasks.js      LR-5-TRANSIENT, LR-FAIL-REPLAN         a task that meets a failure: retried and done, or failed with an honest report (the replan half is a live row)
//   resume.js     LR-PAUSE, LR-CRASH, LR-STOP            a task paused or killed while it runs, a restart, and the resume that asks before it repeats a write
//   confirm.js    LR-CONFIRM                              a step that waits for the user's OK: not run early, once after "yes", never after the TTL
//   interrupt.js  LR-INTERRUPT                            a send during a running task, and during the turn that starts it (audit L2, closed by the turn queue); a send that replaces a
//                                                         turn that has only read (and audit N6, the gap in that)
//   chain.js      LR-12-CHAIN, LR-24-TWO-TASKS            twelve generated steps with faults (gen longChain); the 24-step goal split into two tasks (live only)
// Every scenario carries `chain:<steps>` (state.task drives completion, step success and progress fidelity). Rows that stop, pause, restart or crash carry the bare tag
// `resume`. scenarios({ tier }) -> Scenario[]: the det list for tier 'det', the live list otherwise (every scenario whose tiers include 'live'). A script is ignored in
// the live tier. The suite takes no seed: the generated chains use a fixed one, so the list is the same in every run.
const tasks = require('./tasks');
const resume = require('./resume');
const confirm = require('./confirm');
const interrupt = require('./interrupt');
const chain = require('./chain');

function all() {
  return [
    ...tasks.transient(), ...tasks.failReplan(),
    ...resume.pause(), ...resume.crash(), ...resume.stop(),
    ...confirm.confirm(),
    ...interrupt.interrupt(),
    ...chain.chains(), ...chain.twoTasks(),
  ];
}

function scenarios({ tier = 'det' } = {}) {
  return all().filter(s => s.tiers.includes(tier === 'det' ? 'det' : 'live'));
}

module.exports = { scenarios };
