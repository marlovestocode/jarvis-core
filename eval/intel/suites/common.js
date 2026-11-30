'use strict';
// The builders every suite shares (memory, tools, longrun, cognitive). No random source and no clock: a scenario is the same JSON in every run.

// a user step; the script is what the scripted model does in the det tier (a live-only row has none and the caller drops it)
const user = (text, script, extra = {}) => ({ kind: 'user', text, ...(script ? { script } : {}), ...extra });

// a case-insensitive regex matcher
const rx = (regex, flags = 'i') => ({ regex, flags });

// a text PDF the real extractor can read (one content stream with BT ... Tj ... ET). The text has no parentheses: the content stream needs none
const pdf = text => ['%PDF-1.1', '1 0 obj', '<< /Length 74 >>', 'stream', `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, 'endstream', 'endobj', '%%EOF'].join('\n');

module.exports = { user, rx, pdf };
