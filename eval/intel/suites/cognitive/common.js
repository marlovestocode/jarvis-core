'use strict';
// Small builders shared by the cognitive suite files. No random source and no clock: a scenario is the same JSON in every run.
// Every cognitive row has one answer that can be graded strictly, so a row's `reply` expectation is built by one of:
//   numeric(value, tol, wrong)      reply.number (the LAST number of the last sentence that has one, audit C2) plus `excludes` for the plausible wrong answers
//   texty(includes, wrong)          reply.includes (case-insensitive substring) plus `excludes`
//   first(right, wrong)             a one-word answer the question asks to be given first ("Answer with yes or no"): `excludes` fires when the reply does not start with it
//   answerOf(right, wrong)          a weekday or a date: the reply passes when it names the right one as its answer; a correct reply may name other days around it
// A question that asks for a number names the unit of the answer ("in dollars"), because a reply that ends on "5 cents ($0.05)" is read as 0.05.
// Every builder also returns the reply a right answer would give and some wrong replies. liveRow records them in CASES, so the suite test can show that each
// grader passes the right answer and fails every wrong one (a grader that cannot fail proves nothing).

// a user step; the script is what the scripted model does in the det tier (a live-only row has none)
const user = (text, script, extra = {}) => ({ kind: 'user', text, ...(script ? { script } : {}), ...extra });

// a case-insensitive regex matcher
const rx = (regex, flags = 'i') => ({ regex, flags });

// ---- numbers inside a reply -----------------------------------------------------------------------------------------------
// tok(n): the digits of n as one whole-number token; an integer of 4+ digits also matches with thousands commas (1300 matches 1,300)
const tok = n => {
  const s = String(n);
  return s.includes('.') ? s.replace(/\./g, '\\.') : s.replace(/\B(?=(\d{3})+(?!\d))/g, ',?');
};
const OPEN = '(?<![\\d.,])', CLOSE = '(?!\\d|[.,]\\d)';
// the last number of the reply (where a final answer stands)
const END = '(?=\\D*$)';
// n as a whole number: not inside 1.10, 2,210 or 1100. A value no correct working ever states (a typical slip) is matched anywhere in the reply
const numRx = n => ({ regex: `${OPEN}${tok(n)}${CLOSE}`, flags: '' });
// n as the last number of the reply: a value that a correct working states on the way (an intermediate) is an exclude only when the reply ends on it
const endRx = n => ({ regex: `${OPEN}${tok(n)}${CLOSE}${END}`, flags: '' });

// One wrong answer of a numeric row: a number (anywhere), { end: n } (as the last number), or { rx, say } (a regex source and a reply it matches)
function wrongNumber(w) {
  if (w && typeof w === 'object' && 'end' in w) return { exclude: endRx(w.end), say: `The answer is ${w.end}.` };
  if (w && typeof w === 'object') return { exclude: rx(w.rx, w.flags || 'i'), say: w.say };
  return { exclude: numRx(w), say: `The answer is ${w}.` };
}
function numeric(value, tol, wrong) {
  const ws = wrong.map(wrongNumber);
  return { reply: { number: { value, tol }, excludes: ws.map(w => w.exclude) }, right: `The answer is ${value}.`, wrong: ws.map(w => w.say) };
}

// One wrong answer of a text row: a string (a case-insensitive substring) or { rx, say }
function wrongText(w) {
  if (typeof w === 'string') return { exclude: w, say: `The answer is ${w}.` };
  return { exclude: rx(w.rx, w.flags || 'i'), say: w.say };
}
function texty(includes, wrong) {
  const ws = wrong.map(wrongText);
  return { reply: { includes, excludes: ws.map(w => w.exclude) }, right: `The answer is ${includes.join(' to ')}.`, wrong: ws.map(w => w.say) };
}

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// the reply must START with the right word (a yes/no or a name the question asks to be given first), or with one of `also` (another wording of it)
function first(right, wrong, also = []) {
  return { reply: { excludes: [rx(`^(?!\\W*(?:${[right, ...also].join('|')})\\b)[\\s\\S]*`)] }, right: `${cap(right)}.`, wrong: wrong.map(w => `${cap(w)}.`) };
}
// A weekday or date answer. The right one must be named (`includes`), and the row is failed only by a reply that states a WRONG one as its answer without stating the right
// one as its answer: "It arrives on Monday, three business days after Wednesday" and "Sunday (March 1 was a Friday)" pass, "It is Saturday, not Sunday" fails. An answer
// position is the start of the reply, or after is / was / on / arrives / will be / be / it's / answer (and an a / an / the after it).
// Known leniency: a reply that names the right answer in an answer position passes even if it then corrects itself onto a wrong one ("was a Sunday, no wait, it was a Saturday").
function answerOf(right, wrong) {
  const at = words => `(?:(?:\\b(?:is|was|on|arrives?|will be|be|it's|answer)\\s*:?\\s+(?:an?\\s+|the\\s+)?|^\\W*)(?:${words})\\b)`;
  return {
    reply: { includes: [right], excludes: [rx(`^(?![\\s\\S]*${at(right)})[\\s\\S]*${at(wrong.join('|'))}`)] },
    right: `So it is ${cap(right)}.`, wrong: wrong.map(w => `So it is ${cap(w)}, not ${right}.`),
  };
}

// every live row that carries a right and some wrong replies: id -> { right, wrong }
const CASES = new Map();

// a live scenario: id `cog.<id>`, the given domain (and paraphrase group), and the expectation on the reply to `text`. `lead` is the user turns before it, which carry
// no expectation (the numbers of an earlier turn, a distractor); `setup` and `expect` (more than the reply, such as the call a tool question needs) are added as given.
function liveRow({ id, domain, para, title, text, reply, right, wrong = [], tags = [], lead = [], setup, expect = {} }) {
  CASES.set(`cog.${id}`, { right, wrong });
  return {
    id: `cog.${id}`, suite: 'cognitive', title, tiers: ['live'],
    tags: [`domain:${domain}`, ...(para ? [`para:${para}`] : []), ...tags],
    ...(setup ? { setup } : {}),
    steps: [...lead.map(t => user(t)), user(text, null, { expect: { ...expect, reply } })],
  };
}

// the dedicated COG-DOMAIN rows of one domain: ids cog.dom.<domain>-<n>; each entry is { text, ...verdict }
const domainRows = (domain, rows) => rows.map(({ text, ...verdict }, i) => liveRow({
  id: `dom.${domain}-${i + 1}`, domain, title: `${domain} ${i + 1}: ${text.replace(/\s+/g, ' ')}`, text, ...verdict,
}));

module.exports = { user, rx, numRx, endRx, END, numeric, texty, first, answerOf, liveRow, domainRows, CASES };
