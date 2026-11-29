'use strict';
// Small builders shared by the tools suite files. No random source and no clock: a scenario is the same JSON in every run.

// a user step; the script is what the scripted model does in the det tier and is dropped for a live-only scenario by the caller
const user = (text, script, extra = {}) => ({ kind: 'user', text, ...(script ? { script } : {}), ...extra });

// a case-insensitive regex matcher
const rx = (regex, flags = 'i') => ({ regex, flags });

// the scenario shell: id `tools.<row>`, suite tools, the given tiers and tags; the rest (setup, faults, steps, expectedGap) is passed in
const scenario = (id, title, tiers, tags, rest) => ({ id: `tools.${id}`, suite: 'tools', title, tiers, tags, ...rest });

// a text PDF the real extractor can read (one content stream with BT ... Tj ... ET), as the memory suite's working-memory scenarios use
const pdf = text => ['%PDF-1.1', '1 0 obj', '<< /Length 74 >>', 'stream', `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, 'endstream', 'endobj', '%%EOF'].join('\n');

// a script that calls one tool and answers with its result; `parallel` is never used here
const calling = (name, args, reply = `{{result:${name}}}`) => ({ calls: [{ name, args }], reply });

module.exports = { user, rx, scenario, pdf, calling };
