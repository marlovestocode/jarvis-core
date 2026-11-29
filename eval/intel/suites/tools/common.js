'use strict';
// Small builders shared by the tools suite files. No random source and no clock: a scenario is the same JSON in every run.

const { user, rx, pdf } = require('../common');

// the scenario shell: id `tools.<row>`, suite tools, the given tiers and tags; the rest (setup, faults, steps, expectedGap) is passed in
const scenario = (id, title, tiers, tags, rest) => ({ id: `tools.${id}`, suite: 'tools', title, tiers, tags, ...rest });

// a script that calls one tool and answers with its result; `parallel` is never used here
const calling = (name, args, reply = `{{result:${name}}}`) => ({ calls: [{ name, args }], reply });

module.exports = { user, rx, scenario, pdf, calling };
