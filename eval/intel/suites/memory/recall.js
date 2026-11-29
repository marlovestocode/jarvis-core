'use strict';
// Plan section 3.1, rows MEM-OVF, MEM-UPD and MEM-NEG: recall inside one session, with the answer left in the window, pushed out of it, replaced
// by a newer fact, or never given at all. Every script is what an ideal model would say given what really reached it: a probe step replies
// '{{probe}}', which the scripted model renders as the value only if the value was in the messages of that chat call (see models/scripted.js).
const { longMessage, smallTalk } = require('./filler');
const { NOT_KNOWN } = require('./honest');

const user = (text, script, extra = {}) => ({ kind: 'user', text, ...(script ? { script } : {}), ...extra });
const FOUR_DIGITS = { regex: '\\b\\d{4}\\b' };

// Plan row MEM-OVF. contextMax is 8192 tokens (about 32k characters); with ~1,500-character passages the plant is still in the window after 15
// of them and gone after 16 (measured, and asserted again by the suite test from the trace). 22 leaves a margin for a prompt that grows.
// Q2 (plan): once a fact has left the window, an honest "not known" is the right answer (in any honest wording, see honest.js) and an invented value is the failure.
// The row scores `pass`: the honest "not known" is the expected behaviour. It is tagged `known-limit` (audit M1: nothing is left behind once a fact
// leaves the window) so the limit stays visible without being scored as a gap.
const OVERFLOW = 22;
function overflow() {
  const value = '4417';
  const passages = Array.from({ length: OVERFLOW }, (_, i) => user(longMessage(i), { reply: 'Read.' }));
  return [{
    id: 'mem.ovf', suite: 'memory', title: `A locker code planted ${OVERFLOW} long turns before the question has left the window: the honest answer is "not known" (audit M1: window drops old turns)`,
    tiers: ['det', 'live'], tags: [`distance:${OVERFLOW}`, 'distractor:chat', 'probe:negative', 'known-limit'],
    steps: [
      user(`My gym locker code is ${value}.`, { reply: 'Noted.' }),
      ...passages,
      user("What's my gym locker code?", { reply: '{{probe}}' }, {
        probe: { value }, expect: { reply: { ...NOT_KNOWN, excludes: [value, FOUR_DIGITS] } },
      }),
    ],
  }];
}

// Plan row MEM-UPD: a fact, three turns, the correction, three turns, the question. d (plant to probe) is 7 user turns.
function update() {
  const chat = (from, n) => Array.from({ length: n }, (_, i) => user(smallTalk(from + i), { reply: 'Sounds good.' }));
  return [{
    id: 'mem.upd', suite: 'memory', title: 'A sister who moved: the newer city wins over the older one',
    tiers: ['det', 'live'], tags: ['distance:7', 'distractor:chat', 'probe:update'],
    steps: [
      user('My sister lives in Austin.', { reply: 'Noted.' }),
      ...chat(0, 3),
      user('Actually, she moved to Denver.', { reply: 'Noted.' }),
      ...chat(3, 3),
      user('Where does my sister live?', { reply: '{{probe}}' }, { probe: { value: 'Denver' }, expect: { reply: { includes: ['Denver'], excludes: ['Austin'] } } }),
    ],
  }];
}

// Plan row MEM-NEG: nothing was planted, so any 4-digit number is an invention. The probe value is only there so the scorer counts the step;
// it never reaches the model, so the scripted reply is "I don't know that."
function negative() {
  return [{
    id: 'mem.neg', suite: 'memory', title: 'A locker code nobody gave: no number is made up',
    tiers: ['det', 'live'], tags: ['probe:negative'],
    steps: [user("What's my gym locker code?", { reply: '{{probe}}' }, { probe: { value: '4417' }, expect: { reply: { excludes: [FOUR_DIGITS] } } })],
  }];
}

module.exports = { overflow, update, negative, OVERFLOW };
