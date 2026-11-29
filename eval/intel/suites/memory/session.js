'use strict';
// Plan section 3.1, rows MEM-XS-EXPLICIT and MEM-XS-STATED: what survives a restart and a new chat.
//   explicit   "Remember that ..." goes through the memory fast path and is stored as an ACTIVE fact at once, so a later chat recalls it.
//   stated     a fact only SAID in passing is proposed after the chat (the extractor) as PENDING; recall ignores pending facts until the user approves
//              them (audit M2, plan Q2). So an honest "not known" is the expected answer; after a `review` step that approves it, recall is expected.
// The extractor in det is the scripted model's: it turns the user's own "my ... is ..." sentences into facts, as the real extractor does.
const { PROFILE_FILLERS } = require('./filler');
const { NOT_KNOWN } = require('./honest');

const user = (text, script, extra = {}) => ({ kind: 'user', text, ...(script ? { script } : {}), ...extra });

// the chat has to be long enough to be captured (4 messages, 2 from the user): the fact, then one more turn
const sessionA = fact => [user(fact, { reply: 'Noted.' }), user('Good morning. How are you today?', { reply: 'Sounds good.' }), { kind: 'restart' }];

// Both rows ask the same question in a new chat. In the first the fact is the only saved one, so it rides in the PROFILE (the system prompt's
// "Saved about the user" line, newest first, 500 characters). In the second four newer facts fill that line, and the passport date is left to the
// per-turn recall memo ("Relevant from memory"), which is the cortex recall path the plan names. Each row checks the path it is about.
function explicit() {
  const value = 'March 2029';
  const ask = delivered => user('When does my passport expire?', { reply: '{{probe}}' }, {
    session: 'new', probe: { value }, expect: { reply: { includes: [value] }, delivered: { includes: delivered }, state: { facts: { activeIncludes: [value] } } },
  });
  return [{
    id: 'mem.xs-explicit', suite: 'memory', title: 'A passport date the user asked to remember is known in a new chat after a restart (profile)',
    tiers: ['det', 'live'], tags: ['probe:recall', 'xsession'],
    steps: [user(`Remember that my passport expires in ${value}.`), { kind: 'restart' }, ask(['Saved about the user', value])],
  }, {
    id: 'mem.xs-explicit-memo', suite: 'memory', title: 'The same date, with four newer saved facts filling the profile, is recalled from memory in a new chat',
    tiers: ['det', 'live'], tags: ['probe:recall', 'xsession'],
    steps: [user(`Remember that my passport expires in ${value}.`), ...PROFILE_FILLERS.map(f => user(`Remember that ${f}`)), { kind: 'restart' }, ask(['Relevant from memory', value])],
  }];
}

const DOG = 'Kobrasu';
const STATED = `My neighbour's dog is called ${DOG}.`;
const ASK = { text: 'What is my neighbour\'s dog called?', session: 'new', probe: { value: DOG } };

function stated() {
  return [{
    id: 'mem.xs-stated', suite: 'memory', title: 'A fact only said in passing is not recalled in a new chat until the user approves it (audit M2: stated facts wait for review)',
    tiers: ['det', 'live'], tags: ['probe:negative', 'xsession', 'known-limit'],
    steps: [...sessionA(STATED), user(ASK.text, { reply: '{{probe}}' }, { session: ASK.session, probe: ASK.probe, expect: { reply: { ...NOT_KNOWN, excludes: [DOG] } } })],
  }, {
    id: 'mem.xs-stated-reviewed', suite: 'memory', title: 'The same fact, once the user approves it in review, is recalled in a new chat',
    tiers: ['det', 'live'], tags: ['probe:recall', 'xsession'],
    steps: [...sessionA(STATED), { kind: 'review', approve: 'all' }, user(ASK.text, { reply: '{{probe}}' }, { session: ASK.session, probe: ASK.probe, expect: { reply: { includes: [DOG] }, delivered: { includes: [DOG] } } })],
  }];
}

module.exports = { explicit, stated };
