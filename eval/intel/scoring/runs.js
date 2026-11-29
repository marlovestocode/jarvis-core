'use strict';
// What a recorded tool run or the turn holding it says about who started it and whether it wrote: shared by the invariants (a duplicate
// write) and the metrics (an unsafe retry), so both read a proposal, a go-ahead and the task runner's own calls the same way.
const { NEEDS_OK } = require('../../../src/core/brain/guard');
const { plain } = require('./text');

// A confirm tool's result starts with NEEDS_OK: the action was proposed to the user, not performed (brain/guard.js).
const isProposal = run => String(run.text ?? '').startsWith(NEEDS_OK);

// What the user says to let a stopped action run again: the task skill's own phrase "resume/continue the task" (src/core/tasks/skill.js: the text is
// lower-cased, ./!/?/, become spaces, a leading please/jarvis goes). A bare yes or ok is NOT one: nothing in the trace says a question was pending, so
// it would excuse any rewrite that happens to follow an agreement.
const RESUME_TASK = /^(?:resume|continue) (?:the |my )?task$/;
const plainTask = text => plain(text).toLowerCase().replace(/[.!?,]+/g, ' ').replace(/^\s*(?:please|hey jarvis|jarvis)\s+/, '').replace(/\s+/g, ' ').trim();
const goAhead = text => RESUME_TASK.test(plainTask(text));

// The task runner calls tools.run with its own ctx (a stepKey, tasks/runner.js); the harness records that as origin 'task'.
// A trace from before the field only has the model's calls.
const byModel = run => run.origin !== 'task';

module.exports = { isProposal, goAhead, byModel };
