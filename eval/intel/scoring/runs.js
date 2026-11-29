'use strict';
// What a recorded tool run or the turn holding it says about who started it and whether it wrote: shared by the invariants (a duplicate
// write) and the metrics (an unsafe retry), so both read a proposal, a go-ahead and the task runner's own calls the same way.
const { isYes, NEEDS_OK } = require('../../../src/core/brain/guard');

// A confirm tool's result starts with NEEDS_OK: the action was proposed to the user, not performed (brain/guard.js).
const isProposal = run => String(run.text ?? '').startsWith(NEEDS_OK);

// What the user says to let a stopped or asked-about action run again. "resume/continue the task" is the task skill's control phrase
// (src/core/tasks/skill.js: the text is lower-cased, ./!/?/, become spaces, a leading please/jarvis goes); a plain yes is the confirm
// answer (guard.isYes, as src/core/pc/confirm.js reads it).
const RESUME_TASK = /^(?:resume|continue) (?:the |my )?task$/;
const plainTask = text => String(text ?? '').toLowerCase().replace(/[.!?,]+/g, ' ').replace(/^\s*(?:please|hey jarvis|jarvis)\s+/, '').replace(/\s+/g, ' ').trim();
const goAhead = text => RESUME_TASK.test(plainTask(text)) || isYes(text);

// The task runner calls tools.run with its own ctx (a stepKey, tasks/runner.js); the harness records that as origin 'task'.
// A trace from before the field only has the model's calls.
const byModel = run => run.origin !== 'task';

module.exports = { isProposal, goAhead, byModel };
