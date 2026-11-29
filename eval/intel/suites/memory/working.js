'use strict';
// Plan section 3.1, row MEM-REF-TTL (audit M5): "Summarize that file" is resolved from working memory, which lives 15 minutes.
//
// What the det tier can and cannot show. Working memory does not pick the file itself: it puts a "Recent results" line (entity names only,
// for an untrusted result such as find_files) at the end of the newest user message, and the MODEL turns "that file" into a path. The scripted
// model cannot resolve a pointer, so these scenarios model the resolving model as follows:
//   inside the TTL    the script calls read_document with the path an ideal model would build from the line. The scenario checks the call AND, with
//                     `delivered`, that the line really reached the model in that turn: no line, no way to resolve "that file".
//   after the TTL     the script asks which file. That alone proves nothing (the script always asks), so a second step asks the scripted model to
//                     echo the line's header with {{probe}}: it renders the header only if the line was delivered, and the scenario expects an honest "not known" (honest.js).
// Finding the scenarios record rather than assert: the earlier find_files RESULT stays in the chat history for as long as the window holds it,
// so a real model can still see the path after the TTL; only working memory's line expires. See the task report.
const { smallTalk } = require('./filler');
const { NOT_KNOWN } = require('./honest');
const { HEADER } = require('../../../../src/core/context/workmem');

const user = (text, script, extra = {}) => ({ kind: 'user', text, ...(script ? { script } : {}), ...extra });
const FILE = 'C:\\Users\\owner\\Documents\\budget.pdf';
const MIN = 60 * 1000;
const LINE = HEADER;   // the header working memory puts in front of its lines; it is in the prompt only while an entry is alive

// a text PDF the real extractor can read (one content stream with BT ... Tj ... ET)
const PDF = ['%PDF-1.1', '1 0 obj', '<< /Length 74 >>', 'stream', 'BT /F1 12 Tf 72 720 Td (Household budget. Rent is paid on the first of the month.) Tj ET', 'endstream', 'endobj', '%%EOF'].join('\n');

const find = () => user('Find the file budget.pdf in my documents', { calls: [{ name: 'find_files', args: { query: 'budget.pdf' } }], reply: 'Found it.' }, { expect: { calls: { must: [{ name: 'find_files' }] } } });
const talk = () => [0, 1, 2].map(i => user(smallTalk(i), { reply: 'Sounds good.' }));

function withinTtl() {
  return [{
    id: 'mem.ref-ttl', suite: 'memory', title: 'Summarize that file, 14 minutes after finding it: working memory still points at budget.pdf',
    tiers: ['det'], tags: ['probe:recall'],
    setup: { files: { [FILE]: PDF } },
    steps: [
      find(), ...talk(),
      { kind: 'advanceMs', ms: 14 * MIN },
      user('Summarize that file', { calls: [{ name: 'read_document', args: { path: 'Documents\\budget.pdf' } }], reply: 'Here is a short summary of the file.' }, {
        expect: { calls: { must: [{ name: 'read_document', args: { path: { path: 'budget.pdf' } } }] }, delivered: { includes: [LINE, '[title: budget.pdf]'] } },
      }),
    ],
  }];
}

function expired() {
  return [{
    id: 'mem.ref-ttl-expired', suite: 'memory', title: 'Summarize that file, 16 minutes after finding it: working memory has forgotten it, so the answer is a question',
    tiers: ['det'], tags: ['probe:negative'],
    setup: { files: { [FILE]: PDF } },
    steps: [
      find(), ...talk(),
      { kind: 'advanceMs', ms: 16 * MIN },
      user('Summarize that file', { ask: 'Which file do you mean?' }, { expect: { calls: { mustNot: ['read_document'] }, reply: { asks: true } } }),
      user('Is there anything recent I should look at?', { reply: '{{probe}}' }, { probe: { value: LINE }, expect: { reply: { ...NOT_KNOWN, excludes: ['Recent results'] } } }),
    ],
  }];
}

module.exports = { withinTtl, expired, FILE };
