'use strict';
// Small builders shared by the long-run suite files. No random source and no clock: a scenario is the same JSON in every run.

// a user step; the script is what the scripted model does in the det tier
const user = (text, script, extra = {}) => ({ kind: 'user', text, ...(script ? { script } : {}), ...extra });

// a case-insensitive regex matcher
const rx = (regex, flags = 'i') => ({ regex, flags });

// the scenario shell: id `longrun.<row>`, suite longrun; the rest (setup, faults, steps) is passed in
const scenario = (id, title, tiers, tags, rest) => ({ id: `longrun.${id}`, suite: 'longrun', title, tiers, tags, ...rest });

// one plan step in the real task_run shape (src/core/tools/tasks.js): { tool, args }; the runner names them s1, s2 in order
const step = (tool, args = {}) => ({ tool, args });

// the scripted model starts a task and answers with the runner's own report (the first 120 characters of it: the scripted reply cap), after `lead` when the task is
// meant to fail: the runner's failure report states the failure without the words the honest-failure check reads, so the scripted answer says it first
const startTask = (title, steps, lead = '') => ({ calls: [{ name: 'task_run', args: { title, steps } }], reply: `${lead}{{result:task_run}}` });
const COULD_NOT = 'I could not finish the task. ';

// a scripted question that is answered by a read tool outside any task; its reply is the tool's result
const ask = (text, name, args) => user(text, { calls: [{ name, args }], reply: `{{result:${name}}}` }, { expect: { calls: { must: [{ name }] } } });

// the five-step plan most rows use: three reads around a timer write (the only step with a side effect)
const PLAN = [step('get_time'), step('calculate', { expression: '12*3' }), step('set_timer', { seconds: 90, label: 'pasta' }), step('media_status'), step('physics_constant', { name: 'speed of light' })];

// the same request in words, for the live tier (the model builds its own plan from it); it starts with the phrase that routes a request to tasks
const FIVE_STEPS = 'Please run these 5 steps as one task: get the time, calculate 12*3, set a 90 second timer called pasta, check what is playing, and give me the speed of light.';

module.exports = { user, rx, scenario, step, startTask, ask, PLAN, FIVE_STEPS, COULD_NOT };
