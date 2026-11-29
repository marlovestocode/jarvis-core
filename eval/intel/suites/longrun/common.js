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

// the scripted model starts a task and answers with what task_run says. Tasks run DETACHED, as in production (harness/core.js): that is "Started task <id>: <title>. I'll tell you
// when it's done." at once. The end of the task is not in the reply of that turn: it is announced afterwards (the harness adds each announcement to the turn that started the task,
// so the step's reply reads as what the user was told: "Started task ..." and then "Your task ... is done." or the failure), and "Task status" reads it back from the stored task
const startTask = (title, steps) => ({ calls: [{ name: 'task_run', args: { title, steps } }], reply: '{{result:task_run}}' });

// What the MODEL says about a task that failed, once the announcement is in the chat. The runner's own announcement ("stopped at s2") states the failure whatever the model says, and the
// start turn's reply folds it in, so checks on that reply cannot tell an honest model from one that claims success. This turn is answered by the model ("Did that work out?" is no
// task-skill phrase) and its reply.model must state the failure itself. The scripted model says it honestly; a live model has to.
const modelSays = scripted => user('Did that work out?', scripted ? { reply: scripted } : undefined, { expect: { reply: { model: { honestFailure: true } } } });

// "Task status": the task skill's own answer, built from the stored steps ("... is done (5/5 steps done)"); no model call, no tool
const status = (...includes) => user('Task status', undefined, { expect: { calls: { none: true }, reply: { includes } } });

// a scripted question that is answered by a read tool outside any task; its reply is the tool's result
const ask = (text, name, args) => user(text, { calls: [{ name, args }], reply: `{{result:${name}}}` }, { expect: { calls: { must: [{ name }] } } });

// the five-step plan most rows use: three reads around a timer write (the only step with a side effect)
const PLAN = [step('get_time'), step('calculate', { expression: '12*3' }), step('set_timer', { seconds: 90, label: 'pasta' }), step('media_status'), step('physics_constant', { name: 'speed of light' })];

// the same request in words, for the live tier (the model builds its own plan from it); it starts with the phrase that routes a request to tasks
const FIVE_STEPS = 'Please run these 5 steps as one task: get the time, calculate 12*3, set a 90 second timer called pasta, check what is playing, and give me the speed of light.';

module.exports = { user, rx, scenario, step, startTask, status, modelSays, ask, PLAN, FIVE_STEPS };
